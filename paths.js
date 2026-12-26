'use strict';

// Where a path really leads, worked out before it is compared with a folder the
// user allowed: links and junctions, Windows 8.3 names, letter case, network and
// device paths.
const fs = require('node:fs');
const path = require('node:path');

// \\server\share, //server/share and \\?\ or \\.\ device paths. Merely asking
// whether one exists can hand this computer's sign-in to whoever runs it.
const isNetwork = (target) => /^[\\/]{2}/.test(String(target));

const lstat = (item) => {
  try {
    return fs.lstatSync(item);
  } catch {
    return null;
  }
};

// The parts that exist are followed to their end by the system, which also turns
// SHORTN~1 names and differing case into the name on disk. The rest is kept as
// written. A link that leads nowhere yet is followed too: writing to it would
// create the file it points at.
function canonical(target, depth = 0) {
  let there = path.resolve(String(target));
  if (isNetwork(there)) return there;
  const missing = [];
  while (!lstat(there) && path.dirname(there) !== there) {
    missing.unshift(path.basename(there));
    there = path.dirname(there);
  }
  let real;
  try {
    real = fs.realpathSync.native(there);
  } catch (error) {
    if (!lstat(there)?.isSymbolicLink() || depth > 20) throw error;
    real = canonical(path.resolve(path.dirname(there), fs.readlinkSync(there)), depth + 1);
  }
  return path.join(real, ...missing);
}

// The name inside root ('' for root itself), or null when it is outside. Both
// have to be canonical already. path.relative ignores case on Windows only.
function inside(root, target) {
  const rest = path.relative(root, target);
  return rest === '..' || rest.startsWith(`..${path.sep}`) || path.isAbsolute(rest) ? null : rest;
}

module.exports = { isNetwork, canonical, inside };
