/** Loads the app's TypeScript in-process and stubs the signed-in session. */
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const session = { user: null, error: null, client: null };

const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "@/lib/supabase/server") return request;
  const target = request.startsWith("@/") ? path.join(root, request.slice(2)) : request;
  return resolveFilename.call(this, target, ...rest);
};
require.cache["@/lib/supabase/server"] = {
  id: "@/lib/supabase/server",
  loaded: true,
  exports: { createClient: async () => ({ from: (t) => session.client.from(t), auth: { getUser: async () => ({ data: { user: session.user }, error: session.error }) } }) },
};
const cachePath = require.resolve("next/cache");
require.cache[cachePath] = { id: cachePath, filename: cachePath, loaded: true, exports: { revalidatePath: () => {} } };
// Hosts named gone.* don't resolve and internal.* resolve privately.
require("node:dns/promises").lookup = async (host) => {
  if (host.startsWith("gone.")) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  return [{ address: host.startsWith("internal.") ? "10.0.0.5" : "93.184.215.14", family: 4 }];
};
require.extensions[".ts"] = (mod, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  mod._compile(outputText, filename);
};


module.exports = { session };
