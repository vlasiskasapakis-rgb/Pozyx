// Merge depth measurements from many phone views into one surface, then make a coloured mesh.
// The space is cut into small cubes (voxels). For every measured point, the cubes along the line from
// the camera through that point, just in front of and just behind it, remember how far they are from
// the surface (a "truncated signed distance field", averaged over all views). The surface is where
// that distance is zero; marching cubes turns it into triangles. Units: meters.
import { edgeTable, triTable } from 'three/addons/objects/MarchingCubes.js';

const OFF = 2048, K = 4096;   // voxel index offset and range per axis (about ±120 m at 6 cm)
const keyOf = (x, y, z) => ((x + OFF) * K + (y + OFF)) * K + (z + OFF);
const lin = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };   // sRGB -> linear

export class Fusion {
  constructor({ voxel = 0.06, trunc = 0.18, minRange = 0.25, maxRange = 5 } = {}) {
    Object.assign(this, { voxel, trunc, minRange, maxRange });
    this.index = new Map();   // voxel key -> slot
    this.tsdf = []; this.w = []; this.r = []; this.g = []; this.b = []; this.cw = [];
    this.frames = 0; this.points = 0;
  }
  slot(x, y, z) {
    const k = keyOf(x, y, z);
    let s = this.index.get(k);
    if (s === undefined) {
      s = this.tsdf.length;
      this.index.set(k, s);
      this.tsdf.push(0); this.w.push(0); this.r.push(0); this.g.push(0); this.b.push(0); this.cw.push(0);
    }
    return s;
  }
  // origin: [x, y, z] of the camera; points: flat [x, y, z, ...] in the same space; colors: flat [r, g, b, ...] 0-255 or null
  integrate(origin, points, colors) {
    const [ox, oy, oz] = origin, vs = this.voxel, tr = this.trunc, step = vs * 0.75;
    for (let i = 0; i < points.length; i += 3) {
      const px = points[i], py = points[i + 1], pz = points[i + 2];
      let dx = px - ox, dy = py - oy, dz = pz - oz;
      const dist = Math.hypot(dx, dy, dz);
      if (!(dist > this.minRange && dist < this.maxRange)) continue;
      dx /= dist; dy /= dist; dz /= dist;
      const cr = colors ? colors[i] : 160, cg = colors ? colors[i + 1] : 160, cb = colors ? colors[i + 2] : 160;
      for (let t = -tr; t <= tr; t += step) {
        const qx = px + dx * t, qy = py + dy * t, qz = pz + dz * t;
        const ix = Math.floor(qx / vs), iy = Math.floor(qy / vs), iz = Math.floor(qz / vs);
        // signed distance of this cube's centre: positive in front of the surface (free space)
        const cx = (ix + 0.5) * vs - ox, cy = (iy + 0.5) * vs - oy, cz = (iz + 0.5) * vs - oz;
        const along = cx * dx + cy * dy + cz * dz;
        const sdf = Math.max(-1, Math.min(1, (dist - along) / tr));
        const s = this.slot(ix, iy, iz), w = this.w[s];
        this.tsdf[s] = (this.tsdf[s] * w + sdf) / (w + 1);
        this.w[s] = Math.min(w + 1, 64);
        if (Math.abs(dist - along) < vs * 1.5) {   // colour from points right at the surface
          this.r[s] += cr; this.g[s] += cg; this.b[s] += cb; this.cw[s]++;
        }
      }
      this.points++;
    }
    this.frames++;
  }
  get voxels() { return this.tsdf.length; }

  // The zero surface as an indexed, coloured mesh: { positions, colors (0-1), indices }
  // maxY: leave out everything higher (the ceiling), so the room is open from above like a dollhouse
  mesh({ minWeight = 2, maxY = Infinity } = {}) {
    const vs = this.voxel, pos = [], col = [], idx = [], edgeVert = new Map();
    const val = (x, y, z) => { const s = this.index.get(keyOf(x, y, z)); return s === undefined || this.w[s] < minWeight ? null : s; };
    // corner offsets in the standard (Bourke) order used by the tables
    const C = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
    // each edge: its two corners, the lower corner's offset and the axis it runs along
    const E = [[0, 1, 0, 0], [1, 2, 1, 1], [3, 2, 3, 0], [0, 3, 0, 1], [4, 5, 4, 0], [5, 6, 5, 1], [7, 6, 7, 0], [4, 7, 4, 1], [0, 4, 0, 2], [1, 5, 1, 2], [2, 6, 2, 2], [3, 7, 3, 2]];
    const slots = new Array(8), v = new Array(8);
    for (const [key, s0] of this.index) {
      if (this.w[s0] < minWeight) continue;
      const iz = key % K - OFF, iy = Math.floor(key / K) % K - OFF, ix = Math.floor(key / K / K) - OFF;
      if ((iy + 1.5) * vs > maxY) continue;
      let ok = true, cube = 0;
      for (let c = 0; c < 8; c++) {
        const s = val(ix + C[c][0], iy + C[c][1], iz + C[c][2]);
        if (s === null) { ok = false; break; }
        slots[c] = s; v[c] = this.tsdf[s];
        if (v[c] < 0) cube |= 1 << c;
      }
      if (!ok || cube === 0 || cube === 255 || !edgeTable[cube]) continue;
      const vert = (e) => {
        const [a, b, lo, axis] = E[e], cl = C[lo];
        const k = keyOf(ix + cl[0], iy + cl[1], iz + cl[2]) * 3 + axis;
        let id = edgeVert.get(k);
        if (id !== undefined) return id;
        const t = v[a] / (v[a] - v[b]);   // where the distance crosses zero along the edge
        const ax = (ix + C[a][0] + 0.5) * vs, ay = (iy + C[a][1] + 0.5) * vs, az = (iz + C[a][2] + 0.5) * vs;
        const bx = (ix + C[b][0] + 0.5) * vs, by = (iy + C[b][1] + 0.5) * vs, bz = (iz + C[b][2] + 0.5) * vs;
        pos.push(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t);
        const sa = slots[a], sb = slots[b];
        const ca = this.cw[sa] ? [this.r[sa] / this.cw[sa], this.g[sa] / this.cw[sa], this.b[sa] / this.cw[sa]] : null;
        const cb = this.cw[sb] ? [this.r[sb] / this.cw[sb], this.g[sb] / this.cw[sb], this.b[sb] / this.cw[sb]] : null;
        const cc = ca && cb ? ca.map((x, j) => x + (cb[j] - x) * t) : ca || cb || [160, 160, 160];
        col.push(lin(cc[0]), lin(cc[1]), lin(cc[2]));   // 3D formats keep colours in linear light
        id = pos.length / 3 - 1;
        edgeVert.set(k, id);
        return id;
      };
      const base = cube * 16;
      for (let i = 0; triTable[base + i] !== -1; i += 3) {
        idx.push(vert(triTable[base + i]), vert(triTable[base + i + 1]), vert(triTable[base + i + 2]));
      }
    }
    return { positions: new Float32Array(pos), colors: new Float32Array(col), indices: new Uint32Array(idx) };
  }
}
