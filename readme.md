# Plateit Shape Symmetry

Fix slightly wonky SVG shaped plates by making them perfectly symmetrical left-to-right.

It processes all `.svg` files in a folder, extracts the **first `<path>`**, and rewrites its `d` attribute so that one half (left or right) is mirrored across the centreline of the SVG viewport. The rest of the SVG is left untouched.

## Installation

```bash
npm install
```

## Usage

```bash
node fix-symmetry.mjs /path/to/svg/folder [--out /path/to/output] [--mirror=left|right]
```