// Moves a finished file into place. A rename is instant, but it only works inside one mount: in Docker, folders that
// are mounted separately (the media box mounts /srv/maiki/tmp and /srv/maiki/uploads one by one) refuse it with EXDEV,
// even on the same disk. Then the file is copied (never over an existing one) and the original removed; a copy that
// fails half way is removed, so no half file is left where a whole one is expected.
"use strict";
const fs = require("fs");

/** Move `src` to `dest`. `fsp` is fs.promises (the tests pass a stand-in to make the rename fail). */
async function moveFile(src, dest, fsp = fs.promises) {
  try {
    await fsp.rename(src, dest);
    return "renamed";
  } catch (e) {
    if (!e || e.code !== "EXDEV") throw e;
  }
  try {
    await fsp.copyFile(src, dest, fs.constants.COPYFILE_EXCL);
  } catch (e) {
    if (!e || e.code !== "EEXIST") await fsp.rm(dest, { force: true }).catch(() => {});
    throw e;
  }
  await fsp.rm(src, { force: true });
  return "copied";
}

module.exports = { moveFile };
