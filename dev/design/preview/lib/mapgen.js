/*
 * Dreame map generator for the preview harness.
 *
 * Produces the same shape as the app's getRenderedMap (Contract A, as read by the settings page and
 * the map widget): { width, height, pixels (base64 RGBA), dark, textColor, chargerPos, roomLabels,
 * robotPos, mapMeta }. Colours follow Tasshack's MapRendererColorScheme so the fake map looks like
 * what lib/MapRenderer.js will send. Floor plans are authored rectangles; neighbours get different
 * colours with the app's own colour-index rule.
 */
(function (global) {
  'use strict';

  // Tasshack dreame_vacuum types.py MapRendererColorScheme (segment = [fill, selected]).
  var SCHEMES = {
    dreame_light: {
      floor: [221, 221, 221, 255], wall: [159, 159, 159, 255], outside: [0, 0, 0, 0],
      segment: [[[171, 199, 248], [121, 170, 255]], [[249, 224, 125], [255, 211, 38]], [[184, 227, 255], [141, 210, 255]], [[184, 217, 141], [150, 217, 141]]],
      material: [0, 0, 0, 20], carpet: [0, 0, 0, 35], path: [255, 255, 255, 255],
      text: [255, 255, 255], dark: false,
    },
    dreame_dark: {
      floor: [110, 110, 110, 255], wall: [64, 64, 64, 255], outside: [0, 0, 0, 0],
      segment: [[[46, 81, 142], [12, 92, 232]], [[130, 111, 38], [180, 146, 9]], [[39, 111, 158], [15, 152, 242]], [[83, 104, 56], [76, 168, 63]]],
      material: [255, 255, 255, 20], carpet: [255, 255, 255, 35], path: [200, 200, 200, 255],
      text: [255, 255, 255], dark: true,
    },
    mijia_light: {
      floor: [221, 221, 221, 255], wall: [159, 159, 159, 255], outside: [0, 0, 0, 0],
      segment: [[[131, 178, 255], [105, 142, 204]], [[245, 201, 66], [196, 161, 53]], [[103, 207, 229], [82, 165, 182]], [[255, 155, 101], [204, 124, 81]]],
      material: [0, 0, 0, 20], carpet: [0, 0, 0, 35], path: [255, 255, 255, 255],
      text: [255, 255, 255], dark: false,
    },
    mijia_dark: {
      floor: [150, 150, 150, 255], wall: [119, 133, 153, 255], outside: [0, 0, 0, 0],
      segment: [[[108, 141, 195], [76, 99, 137]], [[188, 157, 62], [133, 111, 44]], [[88, 161, 176], [62, 113, 123]], [[195, 125, 87], [138, 89, 62]]],
      material: [255, 255, 255, 35], carpet: [255, 255, 255, 50], path: [200, 200, 200, 255],
      text: [255, 255, 255], dark: true,
    },
    grayscale: {
      floor: [100, 100, 100, 255], wall: [40, 40, 40, 255], outside: [0, 0, 0, 0],
      segment: [[[90, 90, 90], [95, 95, 95]], [[80, 80, 80], [85, 85, 85]], [[70, 70, 70], [75, 75, 75]], [[60, 60, 60], [65, 65, 65]]],
      material: [255, 255, 255, 20], carpet: [255, 255, 255, 35], path: [200, 200, 200, 255],
      text: [0, 0, 0], dark: true,
    },
  };

  function rectsTouch(a, b) {
    // Shared edge of at least 4 px (a door-width), not just a corner.
    var overlapX = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
    var overlapY = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
    var touchV = (a[2] === b[0] || b[2] === a[0]) && overlapY >= 4;
    var touchH = (a[3] === b[1] || b[3] === a[1]) && overlapX >= 4;
    return touchV || touchH;
  }

  function neighbours(plan) {
    var map = {};
    plan.rooms.forEach(function (r) { map[r.id] = []; });
    plan.rooms.forEach(function (a) {
      plan.rooms.forEach(function (b) {
        if (a.id >= b.id) return;
        var touch = a.rects.some(function (ra) { return b.rects.some(function (rb) { return rectsTouch(ra, rb); }); });
        if (touch) { map[a.id].push(b.id); map[b.id].push(a.id); }
      });
    });
    return map;
  }

  // Tasshack map.py set_segment_color_index (the app's own rule): most-connected rooms first, each
  // takes the least-used colour that none of its neighbours has.
  function colourIndices(plan) {
    var nei = neighbours(plan);
    var order = plan.rooms.slice().sort(function (a, b) {
      return (nei[b.id].length - nei[a.id].length) || (a.id - b.id);
    });
    var idx = {};
    order.forEach(function (room) {
      var used = nei[room.id].filter(function (n) { return n in idx; }).map(function (n) { return idx[n]; });
      var counts = [0, 1, 2, 3].map(function (c) {
        return [c, Object.keys(idx).filter(function (k) { return idx[k] === c; }).length];
      }).sort(function (a, b) { return (a[1] - b[1]) || (a[0] - b[0]); });
      var pick = counts.filter(function (c) { return used.indexOf(c[0]) === -1; })[0];
      idx[room.id] = pick ? pick[0] : 0;
    });
    return idx;
  }

  function blend(dst, o, src) {
    var a = src[3] / 255;
    dst[o] = Math.round(dst[o] * (1 - a) + src[0] * a);
    dst[o + 1] = Math.round(dst[o + 1] * (1 - a) + src[1] * a);
    dst[o + 2] = Math.round(dst[o + 2] * (1 - a) + src[2] * a);
  }

  function toBase64(bytes) {
    var chunk = 0x8000, s = '';
    for (var i = 0; i < bytes.length; i += chunk) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return global.btoa(s);
  }

  function centroid(room) {
    // Centre of the largest rectangle keeps labels inside L-shaped rooms.
    var best = room.rects.slice().sort(function (a, b) {
      return (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]);
    })[0];
    return { x: Math.round((best[0] + best[2]) / 2), y: Math.round((best[1] + best[3]) / 2) };
  }

  /**
   * plan: { width, height, gridSize, left, top, charger: {x,y}, rooms: [{ id, rects: [[x0,y0,x1,y1]],
   *         material: 'wood'|'tile'|'none', carpet?: [x0,y0,x1,y1] }] }
   * names: { [roomId]: display name } (aliases already applied, hidden rooms included)
   * opts: { colorScheme, robotPos, path: [[x,y],...] }
   */
  function render(plan, names, opts) {
    var o = opts || {};
    var scheme = SCHEMES[o.colorScheme] || SCHEMES.dreame_light;
    var w = plan.width, h = plan.height;
    var px = new Uint8ClampedArray(w * h * 4);
    var owner = new Int16Array(w * h).fill(-1);
    var colours = colourIndices(plan);

    // Room fills with floor material.
    plan.rooms.forEach(function (room) {
      var fill = scheme.segment[colours[room.id] % 4][0];
      room.rects.forEach(function (r) {
        for (var y = r[1]; y < r[3]; y++) {
          for (var x = r[0]; x < r[2]; x++) {
            var i = y * w + x, off = i * 4;
            owner[i] = room.id;
            px[off] = fill[0]; px[off + 1] = fill[1]; px[off + 2] = fill[2]; px[off + 3] = 255;
            if (room.material === 'wood' && (y % 6 === 0 || ((x + (Math.floor(y / 6) % 2) * 9) % 18 === 0))) blend(px, off, scheme.material);
            if (room.material === 'tile' && (y % 8 === 0 || x % 8 === 0)) blend(px, off, scheme.material);
          }
        }
      });
      if (room.carpet) {
        var c = room.carpet;
        for (var cy = c[1]; cy < c[3]; cy++) {
          for (var cx = c[0]; cx < c[2]; cx++) {
            if ((cx + cy) % 4 === 0) blend(px, (cy * w + cx) * 4, scheme.carpet);
          }
        }
      }
    });

    // Explored floor that belongs to no room yet (doorway gaps, a fresh corner).
    (plan.loose || []).forEach(function (r) {
      for (var y = r[1]; y < r[3]; y++) {
        for (var x = r[0]; x < r[2]; x++) {
          var off = (y * w + x) * 4;
          if (owner[y * w + x] !== -1) continue;
          px[off] = scheme.floor[0]; px[off + 1] = scheme.floor[1]; px[off + 2] = scheme.floor[2]; px[off + 3] = 255;
          owner[y * w + x] = 0;
        }
      }
    });

    // Walls: 2 px on outer edges, 1 px between rooms, with door gaps where the plan says so.
    var wall = scheme.wall;
    var doors = plan.doors || [];
    function isDoor(x, y) {
      return doors.some(function (d) { return x >= d[0] && x < d[2] && y >= d[1] && y < d[3]; });
    }
    var wallMask = new Uint8Array(w * h);
    for (var y2 = 0; y2 < h; y2++) {
      for (var x2 = 0; x2 < w; x2++) {
        var me = owner[y2 * w + x2];
        if (me === -1) continue;
        var right = x2 + 1 < w ? owner[y2 * w + x2 + 1] : -1;
        var down = y2 + 1 < h ? owner[(y2 + 1) * w + x2] : -1;
        var left = x2 > 0 ? owner[y2 * w + x2 - 1] : -1;
        var up = y2 > 0 ? owner[(y2 - 1) * w + x2] : -1;
        var outer = right === -1 || down === -1 || left === -1 || up === -1;
        var between = (right !== -1 && right !== me) || (down !== -1 && down !== me);
        if (outer) {
          wallMask[y2 * w + x2] = 1;
          if (left === -1 && x2 + 1 < w) wallMask[y2 * w + x2 + 1] = 1;
          if (up === -1 && y2 + 1 < h) wallMask[(y2 + 1) * w + x2] = 1;
        } else if (between && !isDoor(x2, y2)) {
          wallMask[y2 * w + x2] = 1;
        }
      }
    }
    for (var k = 0; k < w * h; k++) {
      if (!wallMask[k]) continue;
      var wo = k * 4;
      px[wo] = wall[0]; px[wo + 1] = wall[1]; px[wo + 2] = wall[2]; px[wo + 3] = 255;
    }

    // Cleaning path (white, as the robot reports it).
    if (Array.isArray(o.path) && o.path.length > 1) {
      for (var p = 1; p < o.path.length; p++) {
        var a = o.path[p - 1], b = o.path[p];
        var steps = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
        for (var s = 0; s <= steps; s++) {
          var lx = Math.round(a[0] + (b[0] - a[0]) * s / (steps || 1));
          var ly = Math.round(a[1] + (b[1] - a[1]) * s / (steps || 1));
          if (lx < 0 || ly < 0 || lx >= w || ly >= h || wallMask[ly * w + lx]) continue;
          blend(px, (ly * w + lx) * 4, [scheme.path[0], scheme.path[1], scheme.path[2], 150]);
        }
      }
    }

    var labels = plan.rooms.map(function (room) {
      var c = centroid(room);
      var rgb = scheme.segment[colours[room.id] % 4][0];
      return { id: room.id, name: names && names[room.id] != null ? names[room.id] : String(room.id), x: c.x, y: c.y, colorIndex: colours[room.id] % 4, color: [rgb[0], rgb[1], rgb[2]] };
    });

    return {
      width: w,
      height: h,
      pixels: toBase64(new Uint8Array(px.buffer)),
      dark: !!scheme.dark,
      textColor: scheme.text.slice(),
      colorScheme: o.colorScheme || 'dreame_light',
      chargerPos: plan.charger ? { x: plan.charger.x, y: plan.charger.y } : null,
      roomLabels: labels,
      robotPos: o.robotPos || null,
      mapMeta: { gridSize: plan.gridSize || 50, left: plan.left || 0, top: plan.top || 0 },
    };
  }

  function roomAt(plan, x, y) {
    var hit = null;
    plan.rooms.forEach(function (room) {
      room.rects.forEach(function (r) { if (x >= r[0] && x < r[2] && y >= r[1] && y < r[3]) hit = room; });
    });
    return hit;
  }

  // Boustrophedon path through a room's largest rectangle, the way a lidar robot covers it.
  function coveragePath(plan, roomId, lane) {
    var room = plan.rooms.filter(function (r) { return r.id === roomId; })[0];
    if (!room) return [];
    var r = room.rects.slice().sort(function (a, b) { return (b[2] - b[0]) * (b[3] - b[1]) - (a[2] - a[0]) * (a[3] - a[1]); })[0];
    var step = lane || 5, pts = [], left = true;
    for (var y = r[1] + 3; y < r[3] - 2; y += step) {
      pts.push(left ? [r[0] + 3, y] : [r[2] - 4, y]);
      pts.push(left ? [r[2] - 4, y] : [r[0] + 3, y]);
      left = !left;
    }
    return pts;
  }

  global.DreameMapGen = {
    SCHEMES: SCHEMES,
    render: render,
    roomAt: roomAt,
    coveragePath: coveragePath,
    colourIndices: colourIndices,
  };
})(typeof window !== 'undefined' ? window : this);
