// hls.js ships its light build (live and recorded video, no subtitles or DRM) without its own type file: it has the
// same API as the full build, so it uses the full build's types.
declare module "hls.js/light" {
  import Hls from "hls.js";
  export default Hls;
}
