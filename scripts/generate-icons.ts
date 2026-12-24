import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

interface IconSpec {
  name: string;
  symbol: string;
  bgHex: string;
  fgHex?: string;
}

const ICONS: readonly IconSpec[] = [
  { name: "workflow-icon", symbol: "command", bgHex: "#4F46E5" },
  { name: "settings", symbol: "gearshape.fill", bgHex: "#64748B" },
  { name: "new-tab", symbol: "plus.square.fill", bgHex: "#2563EB" },
  { name: "new-window", symbol: "macwindow.badge.plus", bgHex: "#0284C7" },
  { name: "incognito", symbol: "eyeglasses", bgHex: "#334155" },
  { name: "duplicate-tab", symbol: "doc.on.doc.fill", bgHex: "#7C3AED" },
  { name: "duplicate-window", symbol: "rectangle.on.rectangle.angled", bgHex: "#9333EA" },
  { name: "copy", symbol: "link", bgHex: "#0D9488" },
  { name: "reload", symbol: "arrow.clockwise", bgHex: "#059669" },
  { name: "close", symbol: "xmark.circle.fill", bgHex: "#DC2626" },
  { name: "pin", symbol: "pin.fill", bgHex: "#EA580C" },
  { name: "mute", symbol: "speaker.slash.fill", bgHex: "#D97706" },
  { name: "code", symbol: "chevron.left.forwardslash.chevron.right", bgHex: "#4F46E5" },
  { name: "history", symbol: "clock.arrow.circlepath", bgHex: "#0891B2" },
  { name: "bookmark", symbol: "star.fill", bgHex: "#EAB308" },
  { name: "downloads", symbol: "arrow.down.circle.fill", bgHex: "#16A34A" },
  { name: "extensions", symbol: "puzzlepiece.extension.fill", bgHex: "#6366F1" },
  { name: "key", symbol: "key.fill", bgHex: "#CA8A04" },
  { name: "flag", symbol: "flag.fill", bgHex: "#DB2777" },
  { name: "trash", symbol: "trash.fill", bgHex: "#E11D48" },
  { name: "zoom", symbol: "plus.magnifyingglass", bgHex: "#475569" },
  { name: "search", symbol: "magnifyingglass", bgHex: "#2563EB" },
  { name: "globe", symbol: "globe", bgHex: "#0EA5E9" },
  { name: "tab", symbol: "macwindow", bgHex: "#3B82F6" },
  { name: "sidebar", symbol: "sidebar.left", bgHex: "#4F46E5" },
  { name: "info", symbol: "info.circle.fill", bgHex: "#64748B" },
];

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT_DIR, "assets", "icons");

const JXA_RENDERER = `
ObjC.import("AppKit");
ObjC.import("Foundation");

function colorFromHex(hex) {
  const clean = hex.replace("#", "");
  const val = parseInt(clean, 16);
  const r = ((val >> 16) & 0xff) / 255.0;
  const g = ((val >> 8) & 0xff) / 255.0;
  const b = (val & 0xff) / 255.0;
  return $.NSColor.colorWithSRGBRedGreenBlueAlpha(r, g, b, 1.0);
}

function renderIcon(spec, outPath) {
  const size = 128;
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, size, size, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0
  );

  $.NSGraphicsContext.saveGraphicsState;
  const ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
  $.NSGraphicsContext.setCurrentContext(ctx);
  ctx.imageInterpolation = $.NSImageInterpolationHigh;

  const isWorkflowIcon = spec.name === "workflow-icon";
  const inset = isWorkflowIcon ? 6 : 30;
  const radius = isWorkflowIcon ? 28 : 16;
  const rect = $.NSMakeRect(inset, inset, size - inset * 2, size - inset * 2);
  const badgePath = $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(rect, radius, radius);

  const base = colorFromHex(spec.bgHex);
  const topColor = base.blendedColorWithFractionOfColor(0.14, $.NSColor.whiteColor) || base;
  const bottomColor = base.blendedColorWithFractionOfColor(0.14, $.NSColor.blackColor) || base;
  const gradient = $.NSGradient.alloc.initWithStartingColorEndingColor(topColor, bottomColor);
  gradient.drawInBezierPathAngle(badgePath, -90);

  const rawSym = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(spec.symbol, $());
  if (rawSym && !rawSym.isNil()) {
    const fg = colorFromHex(spec.fgHex || "#FFFFFF");
    const pointSize = isWorkflowIcon ? 54 : 32;
    const sizeCfg = $.NSImageSymbolConfiguration.configurationWithPointSizeWeight(pointSize, $.NSFontWeightSemibold);
    const colorCfg = $.NSImageSymbolConfiguration.configurationWithPaletteColors($.NSArray.arrayWithObject(fg));
    const fullCfg = sizeCfg.configurationByApplyingConfiguration(colorCfg);
    const sym = rawSym.imageWithSymbolConfiguration(fullCfg);
    const symSize = sym.size;
    const maxDim = isWorkflowIcon ? 68.0 : 40.0;
    const scale = Math.min(maxDim / Math.max(symSize.width, 1), maxDim / Math.max(symSize.height, 1), 1.25);
    const drawW = symSize.width * scale;
    const drawH = symSize.height * scale;
    const drawRect = $.NSMakeRect((size - drawW) / 2.0, (size - drawH) / 2.0, drawW, drawH);
    sym.drawInRectFromRectOperationFraction(drawRect, $.NSZeroRect, $.NSCompositingOperationSourceOver, 1.0);
  }

  $.NSGraphicsContext.restoreGraphicsState;

  const pngData = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
  pngData.writeToFileAtomically(outPath, true);
}

function run(argv) {
  const specJson = $.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null);
  const specs = JSON.parse(ObjC.unwrap(specJson));
  const outDir = argv[1];
  for (let i = 0; i < specs.length; i++) {
    renderIcon(specs[i], outDir + "/" + specs[i].name + ".png");
  }
  return "ok";
}
`;

function main(): void {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-icons-"));
  const jxaFile = path.join(tmpDir, "render.js");
  const specFile = path.join(tmpDir, "specs.json");

  try {
    fs.writeFileSync(jxaFile, JXA_RENDERER, "utf8");
    fs.writeFileSync(specFile, JSON.stringify(ICONS), "utf8");
    execFileSync("/usr/bin/osascript", ["-l", "JavaScript", jxaFile, specFile, OUT_DIR], {
      stdio: "inherit",
    });
    console.log(`Generated ${ICONS.length} PNG icons in ${OUT_DIR}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
