'use strict';
/**
 * Windows only: draws vector outlines (from SvgTools.toShapes) into an Enhanced Metafile.
 *
 * EMF is the vector format Affinity Designer pastes at its real physical size (as one group
 * of curves): unlike SVG/PDF clipboard data, an EMF carries an explicit frame in 0.01 mm.
 * Coordinates are recorded in 1/100 pt so curves stay smooth.
 */
const koffi = require('koffi');

const gdi32 = koffi.load('gdi32.dll');
const user32 = koffi.load('user32.dll');

const RECT = koffi.struct('LXE_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
const POINT = koffi.struct('LXE_POINT', { x: 'int32', y: 'int32' });
const LOGBRUSH = koffi.struct('LXE_LOGBRUSH', { lbStyle: 'uint32', lbColor: 'uint32', lbHatch: 'uintptr' });

const f = {
  GetDC: user32.func('void * __stdcall GetDC(void *hwnd)'),
  ReleaseDC: user32.func('int __stdcall ReleaseDC(void *hwnd, void *hdc)'),
  GetDeviceCaps: gdi32.func('int __stdcall GetDeviceCaps(void *hdc, int index)'),
  CreateEnhMetaFileW: gdi32.func('void * __stdcall CreateEnhMetaFileW(void *hdcRef, str16 file, LXE_RECT *frame, str16 desc)'),
  CloseEnhMetaFile: gdi32.func('void * __stdcall CloseEnhMetaFile(void *hdc)'),
  DeleteEnhMetaFile: gdi32.func('bool __stdcall DeleteEnhMetaFile(void *hemf)'),
  SetMapMode: gdi32.func('int __stdcall SetMapMode(void *hdc, int mode)'),
  SetWindowExtEx: gdi32.func('bool __stdcall SetWindowExtEx(void *hdc, int x, int y, void *old)'),
  SetViewportExtEx: gdi32.func('bool __stdcall SetViewportExtEx(void *hdc, int x, int y, void *old)'),
  SetPolyFillMode: gdi32.func('int __stdcall SetPolyFillMode(void *hdc, int mode)'),
  BeginPath: gdi32.func('bool __stdcall BeginPath(void *hdc)'),
  EndPath: gdi32.func('bool __stdcall EndPath(void *hdc)'),
  CloseFigure: gdi32.func('bool __stdcall CloseFigure(void *hdc)'),
  MoveToEx: gdi32.func('bool __stdcall MoveToEx(void *hdc, int x, int y, void *old)'),
  LineTo: gdi32.func('bool __stdcall LineTo(void *hdc, int x, int y)'),
  PolyBezierTo: gdi32.func('bool __stdcall PolyBezierTo(void *hdc, LXE_POINT *pts, uint32 count)'),
  FillPath: gdi32.func('bool __stdcall FillPath(void *hdc)'),
  StrokePath: gdi32.func('bool __stdcall StrokePath(void *hdc)'),
  CreateSolidBrush: gdi32.func('void * __stdcall CreateSolidBrush(uint32 color)'),
  ExtCreatePen: gdi32.func('void * __stdcall ExtCreatePen(uint32 style, uint32 width, LXE_LOGBRUSH *brush, uint32 n, void *dashes)'),
  GetStockObject: gdi32.func('void * __stdcall GetStockObject(int i)'),
  SelectObject: gdi32.func('void * __stdcall SelectObject(void *hdc, void *obj)'),
  DeleteObject: gdi32.func('bool __stdcall DeleteObject(void *obj)'),
};

const MM_ANISOTROPIC = 8, WINDING = 2, HORZSIZE = 4, VERTSIZE = 6, HORZRES = 8, VERTRES = 10;
const NULL_BRUSH = 5, NULL_PEN = 8;
const PS_GEOMETRIC = 0x00010000, PS_SOLID = 0, PS_ENDCAP_FLAT = 0x200, PS_JOIN_MITER = 0x2000;
const UNITS_PER_PT = 100; // logical resolution: 1/100 pt

const colorref = ([r, g, b]) => (r | (g << 8) | (b << 16)) >>> 0;

/** Returns an HENHMETAFILE handle (the caller hands it to the clipboard or deletes it). */
function makeEmf({ widthPt, heightPt, shapes }) {
  const mm = (pt) => (pt * 25.4) / 72;
  const frame = { left: 0, top: 0, right: Math.round(mm(widthPt) * 100), bottom: Math.round(mm(heightPt) * 100) };

  const screen = f.GetDC(null);
  const dpmmX = f.GetDeviceCaps(screen, HORZRES) / f.GetDeviceCaps(screen, HORZSIZE);
  const dpmmY = f.GetDeviceCaps(screen, VERTRES) / f.GetDeviceCaps(screen, VERTSIZE);
  const hdc = f.CreateEnhMetaFileW(screen, null, frame, null);
  f.ReleaseDC(null, screen);
  if (!hdc) throw new Error('Could not create the EMF');

  // logical units = 1/100 pt, mapped onto the reference device's pixels
  f.SetMapMode(hdc, MM_ANISOTROPIC);
  f.SetWindowExtEx(hdc, Math.round(widthPt * UNITS_PER_PT), Math.round(heightPt * UNITS_PER_PT), null);
  f.SetViewportExtEx(hdc, Math.max(1, Math.round(mm(widthPt) * dpmmX)), Math.max(1, Math.round(mm(heightPt) * dpmmY)), null);
  f.SetPolyFillMode(hdc, WINDING);

  const U = (v) => Math.round(v * UNITS_PER_PT);
  const tracePath = (subpaths) => {
    f.BeginPath(hdc);
    for (const sp of subpaths) {
      for (const g of sp.segs) {
        if (g[0] === 'M') f.MoveToEx(hdc, U(g[1]), U(g[2]), null);
        else if (g[0] === 'L') f.LineTo(hdc, U(g[1]), U(g[2]));
        else f.PolyBezierTo(hdc, [{ x: U(g[1]), y: U(g[2]) }, { x: U(g[3]), y: U(g[4]) }, { x: U(g[5]), y: U(g[6]) }], 3);
      }
      if (sp.closed) f.CloseFigure(hdc);
    }
    f.EndPath(hdc);
  };

  const nullPen = f.GetStockObject(NULL_PEN);
  const nullBrush = f.GetStockObject(NULL_BRUSH);
  for (const s of shapes) {
    if (s.fill) {
      const brush = f.CreateSolidBrush(colorref(s.fill));
      const oldB = f.SelectObject(hdc, brush);
      const oldP = f.SelectObject(hdc, nullPen);
      tracePath(s.subpaths);
      f.FillPath(hdc);
      f.SelectObject(hdc, oldB); f.SelectObject(hdc, oldP);
      f.DeleteObject(brush);
    }
    if (s.stroke && s.strokeWidth > 0) {
      const pen = f.ExtCreatePen(PS_GEOMETRIC | PS_SOLID | PS_ENDCAP_FLAT | PS_JOIN_MITER,
        Math.max(1, U(s.strokeWidth)), { lbStyle: 0, lbColor: colorref(s.stroke), lbHatch: 0 }, 0, null);
      const oldP = f.SelectObject(hdc, pen);
      const oldB = f.SelectObject(hdc, nullBrush);
      tracePath(s.subpaths);
      f.StrokePath(hdc);
      f.SelectObject(hdc, oldP); f.SelectObject(hdc, oldB);
      f.DeleteObject(pen);
    }
  }
  const hemf = f.CloseEnhMetaFile(hdc);
  if (!hemf) throw new Error('Could not finish the EMF');
  return hemf;
}

module.exports = { makeEmf, deleteEmf: (h) => f.DeleteEnhMetaFile(h) };
