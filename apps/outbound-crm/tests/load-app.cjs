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
require.extensions[".ts"] = (mod, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  mod._compile(outputText, filename);
};


module.exports = { session };
