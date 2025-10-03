#!/usr/bin/env node
// Usage:
//   node fix-symmetry.mjs /path/to/svg/folder [--out /path/to/output] [--mirror=left|right]
//   If --out is omitted, files are overwritten in place.
//   Default mirror=left (left → right).

import fs from "fs-extra";
import path from "path";
import fg from "fast-glob";
import * as cheerio from "cheerio";

import paper from "paper";
import { createCanvas } from "canvas";
import { JSDOM } from "jsdom";

function setupPaperForSize(width = 1024, height = 1024) {
  const dom = new JSDOM(`<!DOCTYPE html><html><body><canvas id="c"></canvas></body></html>`);
  const canvas = createCanvas(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
  paper.setup(canvas);
  return { window: dom.window, canvas };
}

function getViewBox($svg) {
  const vb = $svg.attr("viewBox");
  if (vb) {
    const [minX, minY, w, h] = vb.split(/\s+|,/).map(Number);
    return { minX, minY, width: w, height: h };
  }
  const width = Number(($svg.attr("width") || "").replace(/px$/, "")) || 0;
  const height = Number(($svg.attr("height") || "").replace(/px$/, "")) || 0;
  return { minX: 0, minY: 0, width, height };
}

// --- build path string manually (avoids setPathData/exportSVG issues)
// replaces the previous pathToD
function pathToD(path, precision = 3) {
  const segs = path.segments || [];
  if (!segs.length) return "";

  const fmt = (n) => Number(n.toFixed(precision));
  const addCubic = (a, b) => {
    const p1 = a.point.add(a.handleOut);
    const p2 = b.point.add(b.handleIn);
    const p  = b.point;
    return ` C${fmt(p1.x)} ${fmt(p1.y)},${fmt(p2.x)} ${fmt(p2.y)},${fmt(p.x)} ${fmt(p.y)}`;
  };

  let d = `M${fmt(segs[0].point.x)} ${fmt(segs[0].point.y)}`;

  // segments 1..n-1
  for (let i = 1; i < segs.length; i++) {
    const prev = segs[i - 1];
    const cur  = segs[i];
    if (prev.handleOut.isZero() && cur.handleIn.isZero()) {
      d += ` L${fmt(cur.point.x)} ${fmt(cur.point.y)}`;
    } else {
      d += addCubic(prev, cur);
    }
  }

  // IMPORTANT: if closed, write the closing segment (last -> first) as curve/line,
  // then Z to keep it explicitly closed.
  if (path.closed) {
    const last = segs[segs.length - 1];
    const first = segs[0];
    if (last.handleOut.isZero() && first.handleIn.isZero()) {
      d += ` L${fmt(first.point.x)} ${fmt(first.point.y)}`;
    } else {
      d += addCubic(last, first);
    }
    d += " Z";
  }

  return d;
}


function symmetrizeFirstPath(svgString, mirrorSide = "left") {
  const $ = cheerio.load(svgString, { xmlMode: true });
  const $svg = $("svg").first();
  if ($svg.length === 0) throw new Error("No <svg> root found.");

  const $firstPath = $svg.find("path").first();
  if ($firstPath.length === 0) return { svg: svgString, changed: false };

  const d = $firstPath.attr("d");
  if (!d) return { svg: svgString, changed: false };

  const vb = getViewBox($svg);
  let cx = (vb.minX || 0) + (vb.width || 0) / 2;

  setupPaperForSize(Math.max(2, vb.width || 1024), Math.max(2, vb.height || 1024));
  paper.project.clear();

  let pathItem = new paper.Path(d);
  
  if (!pathItem) return { svg: svgString, changed: false };

  if (!vb.width) {
    const b = pathItem.bounds;
    cx = b.left + b.width / 2;
  }

  if (pathItem.className === "Path" && !pathItem.closed) pathItem.closePath();

  const bbox = pathItem.bounds;
  const tall = 10 * Math.max(bbox.width, bbox.height, vb.width || 0, vb.height || 0) || 10000;

  let half;
  if (mirrorSide === "left") {
    const leftRect = new paper.Path.Rectangle(
      new paper.Point(bbox.left - tall, bbox.top - tall),
      new paper.Point(cx, bbox.bottom + tall)
    );
    half = pathItem.intersect(leftRect, { insert: false });
    if (!half || half.isEmpty()) half = pathItem.clone({ insert: false });
  } else {
    const rightRect = new paper.Path.Rectangle(
      new paper.Point(cx, bbox.top - tall),
      new paper.Point(bbox.right + tall, bbox.bottom + tall)
    );
    half = pathItem.intersect(rightRect, { insert: false });
    if (!half || half.isEmpty()) half = pathItem.clone({ insert: false });
  }

  const mirror = half.clone({ insert: false });
  mirror.scale(-1, 1, new paper.Point(cx, 0));

  const sym = half.unite(mirror, { insert: false });
  if (!sym) return { svg: svgString, changed: false };
  //try { sym.simplify(0.2); } catch (_) {}

  const newD = pathToD(sym);
  if (!newD) return { svg: svgString, changed: false };

  $firstPath.attr("d", newD);
  return { svg: $.xml(), changed: true };
}

(async function main() {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: node fix-symmetry.mjs /path/to/svg/folder [--out /path/to/output] [--mirror=left|right]");
    process.exit(1);
  }

  const outIdx = process.argv.indexOf("--out");
  const outDir = outIdx > -1 ? process.argv[outIdx + 1] : null;
  if (outDir) await fs.ensureDir(outDir);

  const mirrorArg = process.argv.find(arg => arg.startsWith("--mirror="));
  const mirrorSide = mirrorArg ? mirrorArg.split("=")[1] : "left";

  const pattern = path.join(dir, "**/*.svg").replace(/\\/g, "/");
  const files = await fg(pattern);

  let changedCount = 0;
  for (const f of files) {
    try {
      const original = await fs.readFile(f, "utf8");
      const { svg, changed } = symmetrizeFirstPath(original, mirrorSide);
      const dest = outDir ? path.join(outDir, path.basename(f)) : f;
      await fs.writeFile(dest, svg, "utf8");
      console.log(`${changed ? "✔" : "•"} ${path.basename(f)} (${mirrorSide}) ${changed ? "updated" : "unchanged"}`);
      if (changed) changedCount++;
    } catch (err) {
      console.error(`✖ ${path.basename(f)}  ${err.message}`);
    }
  }
  console.log(`Done. ${changedCount}/${files.length} updated.`);
})();

