/** Build-time constants injected by Vite (`define` in vite.config.ts). */
declare const __APP_VERSION__: string;

/**
 * GeoJSON assets are loaded with `?url` so ECharts can fetch them at runtime
 * instead of inlining the polygons into the JS bundle.
 */
declare module '*?url' {
  const url: string;
  export default url;
}
