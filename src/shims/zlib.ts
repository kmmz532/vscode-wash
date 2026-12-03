// just-bashのブラウザ版ビルドが参照するnode:zlibの代替。gzip系の機能は利用できない。
function unsupported(): never {
  throw new Error("gzip is not supported in the browser");
}

export const constants = {};
export const gzipSync = unsupported;
export const gunzipSync = unsupported;
