/** biome-ignore-all lint/style/noExcessiveLinesPerFile: the migration inventory and Agent prompt are deliberately distributed as one dependency-free file. */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const secretPattern = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bAKIA[A-Z0-9]{16}\b/;

/** @param {string} path */
function pathInfo(path) {
  try {
    const stat = lstatSync(path);
    const kind = stat.isSymbolicLink()
      ? 'symlink'
      : stat.isDirectory()
        ? 'directory'
        : stat.isFile()
          ? 'file'
          : 'other';
    return { path, kind, ...(kind === 'symlink' ? { linkTarget: readlinkSync(path) } : {}) };
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
      return { path, kind: 'missing' };
    throw error;
  }
}

/** @param {string} path @returns {any} */
function jsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** @param {string} path @returns {any} */
function jsonObject(path) {
  const value = jsonFile(path);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`Expected a JSON object: ${path}`);
  return value;
}

/** @param {string} root @param {boolean} [excludeState] */
function digestPath(root, excludeState = false) {
  const hash = createHash('sha256');
  let entries = 0;
  let bytes = 0;
  /** @param {string} path @param {string} name */
  const visit = (path, name) => {
    if (excludeState && name.split(sep)[0] === 'state') return;
    if (++entries > 100_000) throw new Error(`Digest entry budget exceeded: ${root}`);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      hash.update(`directory:${name}\n`);
      const children = readdirSync(path).sort((left, right) => left.localeCompare(right));
      for (const child of children) visit(join(path, child), name ? join(name, child) : child);
    } else if (stat.isFile()) {
      bytes += stat.size;
      if (stat.size > 128 * 1024 * 1024 || bytes > 512 * 1024 * 1024)
        throw new Error(`Digest byte budget exceeded: ${root}`);
      hash.update(`file:${name}:${stat.mode & 0o777}\n`);
      hash.update(readFileSync(path));
    } else if (stat.isSymbolicLink()) hash.update(`symlink:${name}:${readlinkSync(path)}\n`);
  };
  visit(root, '');
  return hash.digest('hex');
}

/** @param {string} root */
function filesBelow(root) {
  if (pathInfo(root).kind !== 'directory') return [];
  /** @type {string[]} */
  const files = [];
  /** @param {string} path */
  const visit = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile()) files.push(child);
      if (files.length > 20_000) throw new Error(`Inventory file budget exceeded: ${root}`);
    }
  };
  visit(root);
  return files.sort();
}

/** @param {string} content */
function metadata(content) {
  const end = content.indexOf('\n---', 4);
  const frontmatter = content.startsWith('---\n') && end > 0 ? content.slice(4, end) : '';
  return Object.fromEntries(
    [...frontmatter.matchAll(/^([a-z][a-z0-9-]*):\s*(.*)$/gim)].map((match) => [
      match[1],
      match[2].trim(),
    ]),
  );
}

/** @param {string} path @param {Record<string, string>} meta @param {boolean} sensitive @param {boolean} taskHistory @param {boolean} canonicalProfile */
function documentPlan(path, meta, sensitive, taskHistory, canonicalProfile) {
  if (sensitive)
    return {
      kind: 'memory',
      source: path,
      action: 'blocked-sensitive',
      reason: 'Potential secret detected; no metadata or body content was copied into the report',
    };
  const base = {
    kind: 'memory',
    source: path,
    sourceType: meta.type || 'unknown',
    schemaVersion: meta['schema-version'] || 'unknown',
  };
  if (taskHistory)
    return {
      ...base,
      action: 'preserve-task-history',
      reason: 'Keep progress with the old Task and reference it from the v4 proposal',
    };
  if (canonicalProfile)
    return {
      ...base,
      action: 'review-profile',
      reason: 'Map only confirmed values to registered explicit/high profile_entries',
    };
  if (['README.md', 'core.md'].includes(basename(path)))
    return {
      ...base,
      action: 'regenerate',
      reason: 'README/Core are derived layout or projection data',
    };
  /** @type {Record<string, string[]>} */
  const types = {
    'user-input': ['convert-memory', 'input', 'input'],
    'analytical-finding': ['convert-memory', 'finding', 'distilled'],
    'operational-experience': ['convert-memory', 'experience', 'distilled'],
    'session-handoff': ['import-historical-handoff', 'handoff', 'episode'],
  };
  const selected = types[meta.type];
  if (selected)
    return {
      ...base,
      action: selected[0],
      targetType: selected[1],
      targetKind: selected[2],
      reason: 'Generate a new memoryId, canonical body, namespace and digests; preserve provenance',
    };
  if (meta.type === 'working-note') {
    const expiry = meta.expiry || meta.expires || meta['expires-on'];
    return {
      ...base,
      action: expiry ? 'convert-memory' : 'review-memory',
      targetType: 'working',
      targetKind: 'working',
      reason: expiry
        ? 'Preserve the validated expiry'
        : 'A current working record requires an explicit expiry',
    };
  }
  return {
    ...base,
    action: 'review-memory',
    reason: 'Agent must choose a current type or preserve the document as history',
  };
}

/** @param {string} path @param {string} targetRoot */
function taskPlan(path, targetRoot) {
  /** @type {any} */
  let task;
  let corrupt = false;
  try {
    task = jsonObject(path);
  } catch {
    task = {};
    corrupt = true;
  }
  return {
    kind: 'task',
    source: path,
    target: join(dirname(targetRoot), 'tasks', '<new-task-id>', 'task.json'),
    action: corrupt
      ? 'review-corrupt-task'
      : task.schemaVersion === 4
        ? 'review-task-v4'
        : 'recreate-task-v4',
    sourceSchemaVersion: typeof task.schemaVersion === 'number' ? task.schemaVersion : 'unknown',
    sourceStatus:
      typeof task.status === 'string' && /^[a-z][a-z0-9_-]{0,40}$/.test(task.status)
        ? task.status
        : 'unknown',
    reason: corrupt
      ? 'Invalid JSON; preserve the ledger and reconstruct it manually'
      : 'Create fresh project/workspace identity and verifier; never inherit old acceptance evidence',
  };
}

/** @param {string} scope @param {string} root @param {string} targetRoot */
function inventoryMemory(scope, root, targetRoot) {
  const files = filesBelow(root);
  const evaluationFiles = files.filter((path) => path.includes(`${sep}host-evals${sep}`));
  const tasks = files.filter(
    (path) => basename(path) === 'task.json' && !evaluationFiles.includes(path),
  );
  const taskDirectories = [...new Set(tasks.map((path) => dirname(path)))];
  /** @param {string} path */
  const inTaskHistory = (path) =>
    taskDirectories.some((directory) => path.startsWith(`${directory}${sep}`));
  const documents = files.filter(
    (path) =>
      path.endsWith('.md') && !evaluationFiles.includes(path) && basename(path) !== '.DS_Store',
  );
  const plans = [];
  for (const path of documents) {
    const content = readFileSync(path, 'utf8');
    const meta = metadata(content);
    const canonicalProfile =
      scope !== 'project' && path === join(root, 'profile.md') && meta.type === 'user-profile';
    plans.push({
      ...documentPlan(
        path,
        meta,
        secretPattern.test(content),
        inTaskHistory(path),
        canonicalProfile,
      ),
      targetRoot,
    });
  }
  for (const path of tasks) plans.push(taskPlan(path, targetRoot));
  if (evaluationFiles.length)
    plans.push({
      kind: 'evaluation',
      source: join(root, 'host-evals'),
      action: 'preserve-evaluation-artifacts',
      files: evaluationFiles.length,
      reason: 'Evaluation artifacts are not Memory or Task input',
    });
  const classified = new Set([...documents, ...tasks, ...evaluationFiles]);
  for (const path of files) {
    if (classified.has(path) || basename(path) === '.DS_Store') continue;
    plans.push({
      kind: 'attachment',
      source: path,
      action: inTaskHistory(path) ? 'preserve-task-history' : 'review-unclassified',
      reason: 'Preserve the original file; review attachments and evidence before any cleanup',
    });
  }
  return {
    entry: {
      scope,
      root,
      files: files.length,
      documents: documents.length,
      tasks: tasks.length,
      hostEvalFiles: evaluationFiles.length,
    },
    plans,
  };
}

/** @param {string} root */
function inventoryRules(root) {
  const files = filesBelow(root).filter((path) => basename(path) !== '.DS_Store');
  const plans = files.map((path) => {
    const name = basename(path);
    const action =
      name === 'AGENTS.md'
        ? 'merge-rules'
        : name === 'repository-map.yaml'
          ? 'migrate-repository-map'
          : name.endsWith('.legacy.md')
            ? 'preserve-legacy'
            : name === 'repository-map.md' || name === 'README.md'
              ? 'regenerate'
              : 'review-rule-file';
    return {
      kind: 'rules',
      source: path,
      action,
      reason:
        action === 'merge-rules'
          ? 'Merge without overwriting existing personal rules'
          : action === 'migrate-repository-map'
            ? 'Validate canonical YAML, then regenerate Markdown and verification'
            : 'Preserve user content and review before replacement',
    };
  });
  return { entry: { root, files: files.length }, plans };
}

/** @param {string} root */
function inventoryState(root) {
  const files = filesBelow(root);
  const plans = [];
  if (files.some((path) => path.includes(`${sep}audit${sep}`)))
    plans.push({ kind: 'state', source: join(root, 'audit'), action: 'preserve-audit' });
  if (files.some((path) => path.includes(`${sep}search${sep}`)))
    plans.push({ kind: 'state', source: join(root, 'search'), action: 'rebuild-search-index' });
  if (files.some((path) => path.includes(`${sep}repository-map${sep}`)))
    plans.push({ kind: 'state', source: join(root, 'repository-map'), action: 'regenerate' });
  const bindings = files.filter(
    (path) => path.includes(`${sep}bindings${sep}`) && path.endsWith('.json'),
  );
  for (const path of bindings) {
    /** @type {any} */
    let binding;
    let corrupt = false;
    try {
      binding = jsonObject(path);
    } catch {
      binding = {};
      corrupt = true;
    }
    plans.push({
      kind: 'project-binding',
      source: path,
      action: corrupt ? 'review-corrupt-binding' : 'review-project-binding',
      sourceSchemaVersion:
        typeof binding.schemaVersion === 'number' ? binding.schemaVersion : 'unknown',
      projectRoot: typeof binding.projectRoot === 'string' ? binding.projectRoot : 'unknown',
      reason: corrupt
        ? 'Invalid JSON; preserve without creating a project identity'
        : 'Do not reuse smoke, stale or foreign project/workspace identities',
    });
  }
  if (files.some((path) => path.includes(`${sep}project-backup${sep}`)))
    plans.push({
      kind: 'state',
      source: join(root, 'project-backup'),
      action: 'review-backup-registry',
      reason:
        'Store/identity v1 may be valid; bindings and portable records require independent checks',
    });
  return { entry: { root, files: files.length }, plans };
}

/** @param {string} home @param {string} project @param {NodeJS.ProcessEnv} env */
function hostCandidates(home, project, env) {
  /** @param {string} name @param {string} fallback */
  const configured = (name, fallback) => env[name]?.trim() || fallback;
  return [
    { adapter: 'hub', root: join(home, '.agents', 'harnessmith') },
    { adapter: 'codex', root: configured('CODEX_HOME', join(home, '.codex')) },
    { adapter: 'claude', root: configured('CLAUDE_CONFIG_DIR', join(home, '.claude')) },
    {
      adapter: 'opencode',
      root: configured(
        'OPENCODE_CONFIG_DIR',
        join(configured('XDG_CONFIG_HOME', join(home, '.config')), 'opencode'),
      ),
    },
    { adapter: 'zed', root: join(home, '.config', 'zed') },
    { adapter: 'kimi-code-cli', root: configured('KIMI_CODE_HOME', join(home, '.kimi-code')) },
    { adapter: 'deepseek', root: configured('DSH_HOME', join(home, '.dsh')) },
    { adapter: 'pi', root: configured('PI_CODING_AGENT_DIR', join(home, '.pi', 'agent')) },
    { adapter: 'cursor', root: join(project, '.cursor') },
  ];
}

/** @param {any} value @param {string} owner @param {{path: string, message: string}[]} issues */
function backupPath(value, owner, issues) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || resolve(value) !== value) {
    issues.push({ path: owner, message: 'Backup path must be null or an absolute string' });
    return null;
  }
  return value;
}

/** @param {any} record @param {string} recordPath @param {string} runtime @param {string} adapter @param {{path: string, message: string}[]} issues */
function inventoryOutputs(record, recordPath, runtime, adapter, issues) {
  /** @type {any[]} */
  const plans = [];
  if (record && !Array.isArray(record.outputs)) {
    issues.push({ path: recordPath, message: 'Install record outputs must be an array' });
    return { outputs: [], plans };
  }
  const recorded = /** @type {any[]} */ (record?.outputs || []);
  const valid = recorded.filter((output) => {
    const validOutput =
      output && typeof output.path === 'string' && resolve(output.path) === output.path;
    if (!validOutput)
      issues.push({ path: recordPath, message: 'Install record contains an invalid output entry' });
    return validOutput;
  });
  const outputs = valid.map((output) => {
    const info = pathInfo(output.path);
    let checksum = null;
    try {
      checksum =
        info.kind === 'missing'
          ? null
          : digestPath(output.path, adapter !== 'hub' && output.path === runtime);
    } catch (error) {
      issues.push({
        path: output.path,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    const linkMatches = output.link ? info.linkTarget === output.link : undefined;
    const backup = backupPath(output.backup, output.path, issues);
    const checksumMatches = Boolean(output.checksum && checksum === output.checksum);
    const managed =
      checksumMatches && (!output.link || (info.kind === 'symlink' && linkMatches === true));
    plans.push({
      kind: 'host-file',
      source: output.path,
      action:
        info.kind === 'missing'
          ? 'review-missing-host-file'
          : managed
            ? 'replace-managed-host-file'
            : 'review-modified-host-file',
      checksumMatches,
      linkMatches,
      backup,
    });
    if (backup && pathInfo(backup).kind !== 'missing')
      plans.push({ kind: 'residue', source: backup, action: 'preserve-install-backup' });
    return {
      ...info,
      recordedChecksum: output.checksum,
      checksumMatches,
      linkMatches,
      backup,
    };
  });
  return { outputs, plans };
}

/** @param {string} adapter @param {string} root @param {string} runtime @param {{path: string, message: string}[]} issues */
function readRuntimeManifest(adapter, root, runtime, issues) {
  const path =
    adapter === 'hub'
      ? join(root, 'skills', 'agent-harness', 'manifest.json')
      : join(runtime, 'manifest.json');
  try {
    return pathInfo(path).kind === 'file' ? jsonFile(path) : undefined;
  } catch (error) {
    issues.push({ path, message: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

/** @param {any} record @param {string} recordPath @param {string} currentRecordPath @param {string|null} recordBackup @param {string[]} recordBackups */
function installationRecordPlans(
  record,
  recordPath,
  currentRecordPath,
  recordBackup,
  recordBackups,
) {
  const plans = [];
  if (record)
    plans.push({
      kind: 'install-record',
      source: recordPath,
      action: 'archive-install-record',
      reason: 'Do not convert old records into schema 4 ownership evidence',
    });
  if (recordBackup && pathInfo(recordBackup).kind !== 'missing')
    plans.push({ kind: 'residue', source: recordBackup, action: 'preserve-install-backup' });
  for (const path of recordBackups)
    if (path !== recordBackup)
      plans.push({ kind: 'residue', source: path, action: 'preserve-install-backup' });
  if (pathInfo(currentRecordPath).kind === 'file')
    plans.push({
      kind: 'install-record',
      source: currentRecordPath,
      action: 'review-existing-kyrbis-record',
    });
  return plans;
}

/** @param {{adapter: string, root: string}} candidate @param {{path: string, message: string}[]} issues */
function inventoryInstallation(candidate, issues) {
  const { adapter, root } = candidate;
  const recordPath = join(root, '.harnessmith', 'install.json');
  const currentRecordPath = join(root, '.kyrbis', 'install.json');
  let record;
  try {
    record = pathInfo(recordPath).kind === 'file' ? jsonObject(recordPath) : undefined;
  } catch (error) {
    issues.push({
      path: recordPath,
      message: error instanceof Error ? error.message : String(error),
    });
  }
  const runtime = join(root, 'agent-harness');
  const residualNames = [
    'AGENTS.md',
    'CLAUDE.md',
    'rules/agent-harness.mdc',
    'skills/agent-harness',
  ];
  if (adapter === 'hub') residualNames.push('entry/AGENTS.md');
  const residues = readdirSafe(root).filter(
    (entry) =>
      /^\.harnessmith-(?:stage|restore)-|\.lock$/.test(entry) || entry.includes('.backup-'),
  );
  const recordBackups = readdirSafe(dirname(recordPath))
    .filter((entry) => entry.startsWith('install.json.backup-'))
    .map((entry) => join(dirname(recordPath), entry));
  const recordBackup = record ? backupPath(record.recordBackup, recordPath, issues) : null;
  const interesting =
    record ||
    residues.length > 0 ||
    recordBackups.length > 0 ||
    pathInfo(runtime).kind !== 'missing' ||
    pathInfo(currentRecordPath).kind === 'file' ||
    residualNames.some((name) => pathInfo(join(root, name)).kind !== 'missing');
  if (!interesting) return { plans: [] };
  const recordPlans = installationRecordPlans(
    record,
    recordPath,
    currentRecordPath,
    recordBackup,
    recordBackups,
  );
  const outputInventory = inventoryOutputs(record, recordPath, runtime, adapter, issues);
  const plans = [...recordPlans, ...outputInventory.plans];
  const outputs = outputInventory.outputs;
  const recordedPaths = new Set(outputs.map((output) => output.path));
  for (const name of residualNames) {
    const path = join(root, name);
    if (pathInfo(path).kind !== 'missing' && !recordedPaths.has(path))
      plans.push({ kind: 'host-file', source: path, action: 'preserve-unmanaged' });
  }
  if (pathInfo(runtime).kind !== 'missing')
    plans.push({
      kind: 'runtime',
      source: runtime,
      action: 'archive-runtime',
      reason: 'Migrate state separately; Kyrbis executes Runtime from its npm package',
    });
  for (const entry of residues)
    plans.push({
      kind: 'residue',
      source: join(root, entry),
      action: entry.includes('.backup-')
        ? 'preserve-install-backup'
        : 'review-interrupted-operation',
    });
  const manifest = readRuntimeManifest(adapter, root, runtime, issues);
  return {
    entry: {
      adapter,
      root,
      recordPath,
      recordSchemaVersion: record?.schemaVersion ?? null,
      packageVersion: record?.packageVersion ?? null,
      currentRecord: pathInfo(currentRecordPath),
      outputs,
    },
    manifest,
    plans,
  };
}

/** @param {string} root */
function readdirSafe(root) {
  return pathInfo(root).kind === 'directory' ? readdirSync(root) : [];
}

/** @param {string} value */
function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** @param {any} report */
function agentPrompt(report) {
  const command = `node ${shellQuote(scriptPath)} --home ${shellQuote(report.paths.home)} --project ${shellQuote(report.paths.project)} --json`;
  return `# Harnessmith → Kyrbis 迁移任务\n\n来源布局：${report.source.kind}。只读脚本尚未迁移或清理任何数据。用以下命令重新取得完整 inventory 和逐对象计划：\n\n\`${command}\`\n\n## 执行约束\n\n- 先展示计划并取得明确授权；备份、安装、覆盖、删除分别授权。\n- 旧 Memory、Task、record 和 backup 保持只读；不得整目录改名接管。\n- 不得直接写 SQLite；通过当前 Kyrbis Runtime 的 typed writer 创建 schema 2 数据。\n- 为每条 Memory 生成新 memoryId、namespace、canonical body 和 digest，并保留 source ref。\n- Profile 仅迁移用户确认的注册维度、explicit/high 条目。\n- 不得继承旧 Task 的 complete/passed；重建 v4 verifier 并重新验收。\n- 不恢复旧 handoff claim，不复用 smoke/stale/foreign projectId 或 workspaceId。\n- host-evals 不进入 Memory；checksum 不匹配和未登记文件不得覆盖。\n- 最后报告 migrated、needs-confirmation、preserved、skipped 及验证结果。\n\n## 顺序\n\n备份与导出 → 安装 Kyrbis/krx-harness → 合并规则和 Repository Map → typed Memory 导入 → Profile 确认 → Task v4 提案 → 受管宿主文件替换 → 验证 → 单独请求清理授权。\n`;
}

/** @param {string} project */
function ignoreBlockPlans(project) {
  const paths = [join(project, '.cursor', '.ignore'), join(project, '.git', 'info', 'exclude')];
  return paths
    .filter(
      (path) =>
        pathInfo(path).kind === 'file' &&
        readFileSync(path, 'utf8').includes('harnessmith managed files'),
    )
    .map((path) => ({
      kind: 'ignore-file',
      source: path,
      action: 'migrate-ignore-block',
      reason:
        'Replace only the exact Harnessmith managed block with the Kyrbis contract; preserve all other lines',
    }));
}

/** @param {string[]} roots @param {any[]} plan @param {(root: string) => {entry: any, plans: any[]}} inventory */
function collectExisting(roots, plan, inventory) {
  const entries = [];
  for (const root of new Set(roots)) {
    if (pathInfo(root).kind !== 'directory') continue;
    const result = inventory(root);
    entries.push(result.entry);
    plan.push(...result.plans);
  }
  return entries;
}

/** @param {string} home @param {string} project @param {string} targetHome @param {string} projectStore @param {NodeJS.ProcessEnv} env @param {any[]} plan */
function collectMemories(home, project, targetHome, projectStore, env, plan) {
  const roots = [
    ['global', env.HARNESS_MEMORY_HOME || join(home, '.agents', 'harnessmith', 'memory')],
    ['legacy-global', join(home, '.agent-docs')],
    ['project', join(project, '.agent-docs')],
  ];
  const memories = [];
  for (const [scope, root] of roots) {
    if (pathInfo(root).kind !== 'directory') continue;
    const targetRoot =
      scope === 'project'
        ? join(projectStore, 'projects', '<new-projectId>', 'agent-docs')
        : join(targetHome, 'memory');
    const result = inventoryMemory(scope, root, targetRoot);
    memories.push(result.entry);
    plan.push(...result.plans);
  }
  return memories;
}

/** @param {string} home @param {string} project @param {string} targetHome @param {string} projectStore @param {any[]} plan */
function collectTargets(home, project, targetHome, projectStore, plan) {
  const targets = [targetHome, projectStore, join(home, '.agents', 'skills', 'krx-harness')].map(
    (path) => pathInfo(path),
  );
  for (const target of targets) {
    if (target.kind === 'missing') continue;
    plan.push({
      kind: 'target',
      source: target.path,
      action: 'resolve-target-conflict',
      reason: 'Inspect and merge explicitly; never overwrite an occupied Kyrbis target',
    });
  }
  if (pathInfo(join(project, '.agent-docs')).kind === 'directory')
    plan.push({
      kind: 'projection',
      source: join(project, '.agent-docs'),
      action: 'replace-project-projection-after-import',
      reason: 'Only after central import and verification; preserve the old directory as backup',
    });
  return targets;
}

/** @param {{home?: string, project?: string, env?: NodeJS.ProcessEnv}} [options] */
export function createMigrationReport(options = {}) {
  const home = resolve(options.home || homedir());
  const project = resolve(options.project || process.cwd());
  const env = options.env || process.env;
  /** @type {{path: string, message: string}[]} */
  const issues = [];
  const installations = [];
  const manifests = [];
  /** @type {any[]} */
  const plan = [];
  for (const candidate of hostCandidates(home, project, env)) {
    const result = inventoryInstallation(candidate, issues);
    if (result.entry) installations.push(result.entry);
    if (result.manifest) manifests.push({ adapter: candidate.adapter, ...result.manifest });
    plan.push(...result.plans);
  }
  plan.push(...ignoreBlockPlans(project));
  if (
    plan.some(
      (item) =>
        item.kind === 'host-file' && item.source.includes(`${sep}skills${sep}agent-harness`),
    )
  )
    plan.push({
      kind: 'skill',
      source: 'agent-harness',
      target: 'krx-harness',
      action: 'install-kyrbis-skill',
      reason:
        'Install through the skills CLI for selected adapters; remove old managed links only after verification',
    });
  const targetHome = resolve(env.HARNESS_HOME || join(home, '.kyrbis'));
  const projectStore = resolve(
    env.HARNESS_PROJECT_MEMORY_STORE || join(targetHome, 'project-memory'),
  );
  const memories = collectMemories(home, project, targetHome, projectStore, env, plan);
  const rules = collectExisting(
    [
      env.HARNESS_PERSONAL_HOME || join(home, '.agents', 'harnessmith', 'rules'),
      join(home, '.agent-harness'),
    ],
    plan,
    inventoryRules,
  );
  const states = collectExisting(
    [
      env.HARNESS_STATE_HOME || join(home, '.agents', 'harnessmith', 'state'),
      join(home, '.harnessmith', 'state'),
      ...installations.map((item) => join(item.root, 'agent-harness', 'state')),
    ],
    plan,
    inventoryState,
  );
  const targets = collectTargets(home, project, targetHome, projectStore, plan);
  const schemas = installations.map((item) => item.recordSchemaVersion);
  const kind =
    schemas.includes(2) && installations.some((item) => item.adapter === 'hub')
      ? 'hub-skill-schema2'
      : schemas.includes(1)
        ? 'main-install-schema1'
        : memories.length || rules.length
          ? 'user-data-only'
          : 'not-found';
  const report = {
    version: 1,
    readonly: true,
    generatedAt: new Date().toISOString(),
    source: { kind, manifests },
    paths: { home, project, targetHome, projectStore },
    inventory: { installations, memories, rules, states, targets },
    plan,
    issues,
  };
  return { ...report, prompt: agentPrompt(report) };
}

/** @param {any} report */
export function renderMarkdown(report) {
  const rows = /** @type {any[]} */ (report.plan)
    .map((item) => `| ${item.kind} | ${item.action} | ${item.source} | ${item.reason || ''} |`)
    .join('\n');
  return `# Harnessmith → Kyrbis read-only migration report\n\n- Source: \`${report.source.kind}\`\n- Installations: ${report.inventory.installations.length}\n- Memory roots: ${report.inventory.memories.length}\n- Planned items: ${report.plan.length}\n- Issues: ${report.issues.length}\n\n## Migration plan\n\n| Kind | Action | Source | Reason |\n| --- | --- | --- | --- |\n${rows}\n\n## Agent Prompt\n\n${report.prompt}`;
}

/** @param {string[]} args */
function parseArgs(args) {
  /** @type {{json: boolean, prompt: boolean, help: boolean, home?: string, project?: string}} */
  const options = { json: false, prompt: false, help: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--prompt') options.prompt = true;
    else if (arg === '--help') options.help = true;
    else if (arg === '--home' || arg === '--project') {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a path`);
      if (arg === '--home') options.home = value;
      else options.project = value;
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.json && options.prompt) throw new Error('--json and --prompt are mutually exclusive');
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(
      'Read-only Harnessmith → Kyrbis inventory and Agent migration plan.\n\nUsage: node harnessmith-to-kyrbis.mjs [--home <path>] [--project <path>] [--json|--prompt]\n',
    );
    return;
  }
  const report = createMigrationReport(options);
  process.stdout.write(
    `${options.prompt ? report.prompt : options.json ? JSON.stringify(report, null, 2) : renderMarkdown(report)}\n`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}
