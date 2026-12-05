/**
 * Shared inline-script capability checks for reasoning read-only proof and mutation
 * classification. These are deliberately bounded recognizers, not a general JS/Python
 * sandbox: unknown execution/module-loading shapes stay unproven.
 */

const jsMutationHints = [
  'writeFile',
  'appendFile',
  'createWriteStream',
  'writeTextFile',
  'copyFile',
  'rename',
  'unlink',
  'truncate',
  'rmSync',
  'rmdirSync',
  'openSync',
  'symlinkSync',
  'linkSync',
  'mkdirSync',
  'chmodSync',
  'chownSync',
  'utimesSync',
  'fs.rm',
  'fs.promises',
];
const jsReadHints = [
  'readFileSync',
  'readFile',
  'createReadStream',
  'readSync',
  'readdirSync',
  'statSync',
  'existsSync',
  'accessSync',
  'lstatSync',
  'fstatSync',
  'readlinkSync',
  'realpathSync',
];
const pythonMutationHints = [
  'write_text',
  'write_bytes',
  'os.remove',
  'os.rename',
  'os.unlink',
  'os.mkdir',
  'os.makedirs',
  'shutil',
  'os.chmod',
  'os.system',
  'os.popen',
  'subprocess',
  'importlib',
  '__import__',
  'ctypes',
  'eval(',
  'exec(',
];
const pythonReadHints = ['read(', 'json.load'];

/**
 * True when a JS script is a provable no-op: after removing string literals and
 * the `require("fs")` import it has no function call, member access, or bracket
 * call left, so it can only declare/assign variables and cannot perform I/O. A
 * dummy printer (`console.log(…)`) or any mutation keeps a call/member access and
 * is never a no-op. Static `import`/`export` (module side effects) are rejected.
 * @param {string} script
 */
function jsScriptIsNoOp(script) {
  let code = script.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gu, '');
  if (/\b(?:import|export)\b/u.test(code)) return false;
  code = code.replace(/require\s*\(\s*\)/gu, '');
  return !/[A-Za-z_$][\w$]*\s*\(|\.\s*[A-Za-z_$][\w$]*|\]\s*\(/u.test(code);
}

/**
 * True when a JS script has a read capability and no mutation capability. A
 * `require('….json')` load is a read of that JSON file (Node parses it without
 * executing guest code), so it counts as a read capability alongside the fs
 * read APIs. A provable no-op (variable declarations only) cannot mutate either.
 * @param {string} script
 */
export function jsScriptReadOnly(script) {
  if (jsMutationHints.some((hint) => script.includes(hint))) return false;
  if (/write\s*\(|\.write\b/u.test(script)) return false;
  // Reading must not acquire subprocess or dynamic-code capabilities. Require is
  // restricted to the fs module or a JSON data file; computed/other module loads fail.
  if (
    /\b(?:eval|Function|exec|execFile|execSync|execFileSync|spawn|spawnSync|fork)\s*\(/u.test(
      script,
    ) ||
    /\bimport\s*\(|child_process|process\.(?:dlopen|binding|getBuiltinModule)/u.test(script)
  ) {
    return false;
  }
  const withoutDataRequires = script.replace(
    /\brequire\s*\(\s*['"](?:fs|node:fs|[^'"]+\.json)['"]\s*\)/gu,
    '',
  );
  if (/\brequire\s*\(/u.test(withoutDataRequires)) return false;
  if (/require\s*\(\s*['"][^'"]*\.json['"]\s*\)/u.test(script)) return true;
  if (jsReadHints.some((hint) => script.includes(hint))) return true;
  return jsScriptIsNoOp(script);
}

/**
 * True when a Python script reads and never opens for write/append or mutates.
 * @param {string} script
 */
export function pythonScriptReadOnly(script) {
  if (/open\s*\([^)]*,\s*(?:mode\s*=\s*)?['"][wax]/u.test(script)) return false;
  if (/\.write\s*\(|\.writelines\s*\(/u.test(script)) return false;
  if (pythonMutationHints.some((hint) => script.includes(hint))) return false;
  const hasOpenRead = /open\s*\([^)]*\)/u.test(script);
  const hasReadCall = pythonReadHints.some((hint) => script.includes(hint));
  return hasOpenRead || hasReadCall;
}
