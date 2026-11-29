// @ts-check
const vscode = require('vscode');
const path = require('path');
const cp = require('child_process');

const PROFILE_KEY = 'dotnetRun.selectedProfile';
const CONFIG_KEY = 'dotnetRun.configuration';
const EXCLUDE = '{**/bin/**,**/obj/**,**/node_modules/**}';

/** @param {vscode.ExtensionContext} context */
function activate(context) {
  const cmd = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  const getProfile = () => context.workspaceState.get(PROFILE_KEY);
  const getConfig = () => context.workspaceState.get(CONFIG_KEY, 'Debug');

  // ---- status bar: profile + configuration ----
  const profileItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1001);
  profileItem.command = 'dotnetRun.selectProfile';
  profileItem.tooltip = 'Select .NET startup profile';
  const configItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
  configItem.command = 'dotnetRun.toggleConfiguration';
  configItem.tooltip = 'Switch Debug / Release';
  context.subscriptions.push(profileItem, configItem);

  const refresh = () => {
    const p = getProfile();
    profileItem.text = `$(rocket) ${p ? p.label : 'Select startup profile'}`;
    configItem.text = `$(gear) ${getConfig()}`;
    profileItem.show();
    configItem.show();
  };
  refresh();

  cmd('dotnetRun.selectProfile', async () => {
    const picked = await pickProfile();
    if (picked) {
      await context.workspaceState.update(PROFILE_KEY, picked);
      refresh();
    }
    return picked;
  });

  cmd('dotnetRun.toggleConfiguration', async () => {
    await context.workspaceState.update(CONFIG_KEY, getConfig() === 'Debug' ? 'Release' : 'Debug');
    refresh();
  });

  const ensureProfile = async () => getProfile() ?? (await vscode.commands.executeCommand('dotnetRun.selectProfile'));

  // ---- run / debug ----
  const start = async (noDebug) => {
    const p = await ensureProfile();
    if (!p) return;
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(p.folder)) ?? vscode.workspace.workspaceFolders?.[0];
    const project = p.config.projectPath;
    if (project) await killRunning(project);

    let config = p.config;
    if (project && getConfig() !== 'Debug') {
      // The C# Dev Kit 'dotnet' debugger always builds Debug, so other configurations use coreclr.
      if ((await runTask('build', project, getConfig())) !== 0) return;
      const program = await msbuildProperty(project, 'TargetPath', getConfig());
      const ls = await readLaunchSettings(project);
      const lp = ls.profiles?.[p.config.launchConfigurationId ?? ''] ?? Object.values(ls.profiles ?? {})[0] ?? {};
      config = {
        name: `${p.label} (${getConfig()})`,
        type: 'coreclr',
        request: 'launch',
        program,
        args: splitArgs(lp.commandLineArgs ?? ''),
        env: lp.environmentVariables ?? {},
        cwd: lp.workingDirectory ?? path.dirname(project),
        console: 'internalConsole',
      };
    }
    const ok = await vscode.debug.startDebugging(folder, config, { noDebug });
    if (!ok) vscode.window.showErrorMessage(`Failed to start '${p.label}'.`);
  };

  cmd('dotnetRun.run', () => start(true));
  cmd('dotnetRun.debug', () => start(false));
  cmd('dotnetRun.pause', () => vscode.commands.executeCommand('workbench.action.debug.pause'));
  cmd('dotnetRun.continue', () => vscode.commands.executeCommand('workbench.action.debug.continue'));
  cmd('dotnetRun.restart', () => vscode.commands.executeCommand('workbench.action.debug.restart'));
  cmd('dotnetRun.stop', () => vscode.commands.executeCommand('workbench.action.debug.stop'));

  // ---- build / rebuild / clean (project of the active file, else startup project) ----
  const currentProject = async () => {
    const doc = vscode.window.activeTextEditor?.document;
    if (doc?.uri.scheme === 'file') {
      const found = await findProjectUpwards(doc.uri.fsPath);
      if (found) return found;
    }
    return (await ensureProfile())?.config.projectPath;
  };
  for (const verb of ['build', 'rebuild', 'clean']) {
    cmd(`dotnetRun.${verb}`, async () => {
      const project = await currentProject();
      if (!project) return vscode.window.showWarningMessage('No .csproj found for the active file.');
      await killRunning(project);
      await runTask(verb, project, getConfig());
    });
  }

  // ---- arguments / environment (stored in Properties/launchSettings.json, like Visual Studio) ----
  cmd('dotnetRun.editArguments', async () => {
    const p = await ensureProfile();
    const project = p?.config.projectPath;
    if (!project) return vscode.window.showWarningMessage('Select a .NET project profile first.');
    const ls = await readLaunchSettings(project);
    ls.profiles ??= {};
    const name = p.config.launchConfigurationId ?? Object.keys(ls.profiles)[0] ?? path.basename(project, '.csproj');
    const lp = (ls.profiles[name] ??= { commandName: 'Project' });

    const args = await vscode.window.showInputBox({
      title: `${name}: command-line arguments`,
      value: lp.commandLineArgs ?? '',
      placeHolder: '--command "open notepad"',
    });
    if (args === undefined) return;
    const env = await vscode.window.showInputBox({
      title: `${name}: environment variables (KEY=VALUE;KEY2=VALUE2)`,
      value: Object.entries(lp.environmentVariables ?? {}).map(([k, v]) => `${k}=${v}`).join(';'),
      placeHolder: 'Jarvis__Llm__Provider=Ollama;Jarvis__Llm__Model=gemma4',
    });
    if (env === undefined) return;

    if (args) lp.commandLineArgs = args; else delete lp.commandLineArgs;
    const vars = Object.fromEntries(
      env.split(';').map((s) => s.trim()).filter((s) => s.includes('=')).map((s) => [s.slice(0, s.indexOf('=')).trim(), s.slice(s.indexOf('=') + 1)]),
    );
    if (Object.keys(vars).length) lp.environmentVariables = vars; else delete lp.environmentVariables;

    const file = launchSettingsUri(project);
    await vscode.workspace.fs.writeFile(file, Buffer.from(JSON.stringify(ls, null, 2) + '\n', 'utf8'));
    if (!p.config.launchConfigurationId) {
      p.config = { ...p.config, launchConfigurationId: name };
      await context.workspaceState.update(PROFILE_KEY, p);
    }
    vscode.window.showInformationMessage(`Saved '${name}' in ${vscode.workspace.asRelativePath(file)}.`);
  });

  // ---- tests in the current file ----
  // Show the Testing view (like ReSharper's Unit Test Sessions) and keep focus in the editor.
  const withTestingView = (command) => async () => {
    const editor = vscode.window.activeTextEditor;
    await vscode.commands.executeCommand('workbench.view.testing.focus');
    if (editor) await vscode.window.showTextDocument(editor.document, editor.viewColumn);
    return vscode.commands.executeCommand(command);
  };
  cmd('dotnetRun.runFileTests', withTestingView('testing.runCurrentFile'));
  cmd('dotnetRun.debugFileTests', withTestingView('testing.debugCurrentFile'));
  cmd('dotnetRun.rerunFailedTests', withTestingView('testing.reRunFailTests'));
  cmd('dotnetRun.coverageFileTests', withTestingView('testing.coverageCurrentFile'));

  // "Run All Tests | Debug All Tests" CodeLens above each test class (Dev Kit shows no gutter icon for classes).
  const classRegex = /^[ \t]*(?:(?:public|internal|private|protected|sealed|abstract|static|partial)\s+)*(?:class|record)\s+(\w+)/gm;
  const runClass = (debug) => async (uri, line, classCount) => {
    const editor = await vscode.window.showTextDocument(uri);
    const pos = new vscode.Position(line, editor.document.lineAt(line).firstNonWhitespaceCharacterIndex);
    editor.selection = new vscode.Selection(pos, pos);
    const kind = debug ? 'debug' : 'run';
    // One class per file: run the file (reliable). Otherwise run the test item at the class cursor.
    const command = classCount > 1 ? `testing.${kind}AtCursor` : `testing.${kind}CurrentFile`;
    return withTestingView(command)();
  };
  cmd('dotnetRun.runClassTests', runClass(false));
  cmd('dotnetRun.debugClassTests', runClass(true));

  // "Run Test | Debug Test" CodeLens above each test method; a [Theory] runs all its cases.
  const testAttrRegex = /^[ \t]*\[[^\]\n]*?\b(?:Fact|Theory|Test|TestMethod|TestCase|DataTestMethod)\b/gm;
  const methodRegex = /^[ \t]*(?:(?:public|internal|private|protected|static|async|virtual|override|new)\s+)+[\w<>\[\],.? ]+?\s+(\w+)\s*(?:<[^>\n]*>)?\s*\(/m;
  const runMethod = (debug) => async (uri, line, character) => {
    const editor = await vscode.window.showTextDocument(uri);
    const pos = new vscode.Position(line, character);
    editor.selection = new vscode.Selection(pos, pos);
    return withTestingView(`testing.${debug ? 'debug' : 'run'}AtCursor`)();
  };
  cmd('dotnetRun.runMethodTest', runMethod(false));
  cmd('dotnetRun.debugMethodTest', runMethod(true));
  const methodLenses = (doc, text) => {
    const seen = new Set();
    return [...text.matchAll(testAttrRegex)].flatMap((a) => {
      const m = methodRegex.exec(text.slice(a.index));
      if (!m) return [];
      const namePos = doc.positionAt(a.index + m.index + m[0].lastIndexOf(m[1]));
      if (seen.has(namePos.line)) return [];
      seen.add(namePos.line);
      const range = new vscode.Range(namePos.line, 0, namePos.line, 0);
      const args = [doc.uri, namePos.line, namePos.character];
      return [
        new vscode.CodeLens(range, { title: '$(run) Run Test', command: 'dotnetRun.runMethodTest', arguments: args }),
        new vscode.CodeLens(range, { title: '$(debug-alt) Debug Test', command: 'dotnetRun.debugMethodTest', arguments: args }),
      ];
    });
  };
  context.subscriptions.push(
    vscode.languages.registerCodeLensProvider({ language: 'csharp' }, {
      provideCodeLenses(doc) {
        if (!isTestFile(doc)) return [];
        const text = doc.getText();
        const classes = [...text.matchAll(classRegex)].filter((m, i, all) => {
          const end = all[i + 1]?.index ?? text.length;
          return /\[(Fact|Theory|Test|TestMethod|TestCase|DataTestMethod)\b/.test(text.slice(m.index, end));
        });
        return classes.flatMap((m) => {
          const line = doc.positionAt(m.index).line;
          const range = new vscode.Range(line, 0, line, 0);
          const args = [doc.uri, line, classes.length];
          return [
            new vscode.CodeLens(range, { title: '$(run-all) Run All Tests', command: 'dotnetRun.runClassTests', arguments: args }),
            new vscode.CodeLens(range, { title: '$(debug-alt) Debug All Tests', command: 'dotnetRun.debugClassTests', arguments: args }),
          ];
        }).concat(methodLenses(doc, text));
      },
    }),
  );

  cmd('dotnetRun.goToImplementation', goToImplementation);

  // Shift+click on an interface (member) → Go to Implementation. Extensions can't see mouse clicks, so a
  // shift+click is recognised as a single mouse selection change that isn't part of a drag or double-click
  // (those follow another mouse event within moments).
  let lastMouseEvent = 0;
  context.subscriptions.push(vscode.window.onDidChangeTextEditorSelection(async (e) => {
    if (e.kind !== vscode.TextEditorSelectionChangeKind.Mouse) return;
    const now = Date.now();
    const sinceLast = now - lastMouseEvent;
    lastMouseEvent = now;
    const editor = e.textEditor;
    const sel = e.selections[0];
    if (editor.document.languageId !== 'csharp' || e.selections.length > 1 || sel.isEmpty || sinceLast < 600) return;
    if (!vscode.workspace.getConfiguration('dotnetRun').get('shiftClickGoToImplementation', true)) return;
    const clicked = sel.active;
    if (!editor.document.getWordRangeAtPosition(clicked) || !(await isInterfaceSymbol(editor.document.uri, clicked))) return;
    if (editor.selection.active.isEqual(clicked)) editor.selection = new vscode.Selection(clicked, clicked);
    await goToImplementation();
  }));

  // Gutter ▷ / Test Explorer runs can't be observed by extensions; VS Code itself opens the Testing view
  // when testing.openTesting = openOnTestStart. Set it in user settings unless the user chose a value.
  const testing = vscode.workspace.getConfiguration('testing');
  const open = testing.inspect('openTesting');
  if (open?.globalValue === undefined && open?.workspaceValue === undefined) {
    testing.update('openTesting', 'openOnTestStart', vscode.ConfigurationTarget.Global).then(undefined, () => {});
  }

  // C# Dev Kit discovers tests (and shows gutter run icons) only after the Testing view is opened.
  // Do that once, the first time a test file is shown.
  let discovered = false;
  const isTestFile = (doc) =>
    doc?.languageId === 'csharp' && /\[(Fact|Theory|Test|TestMethod|TestCase|DataTestMethod)\b/.test(doc.getText());
  const onEditor = (editor) => {
    const isTest = !!editor && isTestFile(editor.document);
    vscode.commands.executeCommand('setContext', 'dotnetRun.isTestFile', isTest);
    if (discovered || !isTest) return;
    discovered = true;
    (async () => {
      await vscode.commands.executeCommand('workbench.view.testing.focus');
      await vscode.commands.executeCommand('workbench.view.explorer');
      await vscode.window.showTextDocument(editor.document, editor.viewColumn);
    })().then(undefined, () => (discovered = false));
  };
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(onEditor));
  context.subscriptions.push(vscode.window.onDidChangeVisibleTextEditors(() => onEditor(vscode.window.activeTextEditor)));
  // At startup the restored editor may not exist yet and Dev Kit may still be loading.
  (async () => {
    await vscode.extensions.getExtension('ms-dotnettools.csdevkit')?.activate().then(undefined, () => {});
    for (const delay of [0, 2000, 5000]) {
      await new Promise((r) => setTimeout(r, delay));
      onEditor(vscode.window.activeTextEditor);
    }
  })();
}

/** Profiles = launch.json configurations + every runnable .csproj (and its launchSettings.json profiles). */
async function pickProfile() {
  /** @type {(vscode.QuickPickItem & {profile?: any})[]} */
  const items = [];
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const configs = vscode.workspace.getConfiguration('launch', folder.uri).get('configurations') ?? [];
    if (configs.length) items.push({ label: 'launch.json', kind: vscode.QuickPickItemKind.Separator });
    for (const c of configs) {
      const config = { ...c };
      if (typeof config.projectPath === 'string') config.projectPath = config.projectPath.replace('${workspaceFolder}', folder.uri.fsPath);
      items.push({ label: c.name, description: c.type, profile: { label: c.name, folder: folder.uri.fsPath, config } });
    }
  }

  const runnable = [];
  for (const uri of await vscode.workspace.findFiles('**/*.csproj', EXCLUDE)) {
    const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
    if (/<OutputType>\s*(Win)?Exe\s*<\/OutputType>/i.test(text) || /Sdk="Microsoft\.NET\.Sdk\.(Web|Worker)"/i.test(text)) runnable.push(uri);
  }
  runnable.sort((a, b) => a.fsPath.localeCompare(b.fsPath));
  if (runnable.length) items.push({ label: 'Projects', kind: vscode.QuickPickItemKind.Separator });

  for (const uri of runnable) {
    const name = path.basename(uri.fsPath, '.csproj');
    const folder = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath ?? path.dirname(uri.fsPath);
    const base = { type: 'dotnet', request: 'launch', projectPath: uri.fsPath };
    items.push({ label: name, description: vscode.workspace.asRelativePath(uri), profile: { label: name, folder, config: { ...base, name } } });
    for (const profileName of Object.keys((await readLaunchSettings(uri.fsPath)).profiles ?? {})) {
      const label = `${name}: ${profileName}`;
      items.push({
        label: `    ${profileName}`,
        description: `${name} · launchSettings.json`,
        profile: { label, folder, config: { ...base, name: label, launchConfigurationId: profileName } },
      });
    }
  }

  if (!items.some((i) => i.profile)) {
    vscode.window.showWarningMessage('No launch configurations or runnable .csproj projects found.');
    return undefined;
  }
  return (await vscode.window.showQuickPick(items, { placeHolder: 'Select startup profile' }))?.profile;
}

const launchSettingsUri = (project) => vscode.Uri.file(path.join(path.dirname(project), 'Properties', 'launchSettings.json'));

async function readLaunchSettings(project) {
  try {
    const text = Buffer.from(await vscode.workspace.fs.readFile(launchSettingsUri(project))).toString('utf8');
    return JSON.parse(text.replace(/^\uFEFF/, '').replace(/^\s*\/\/.*$/gm, ''));
  } catch {
    return {};
  }
}

async function findProjectUpwards(file) {
  let dir = path.dirname(file);
  while (true) {
    const found = await vscode.workspace.findFiles(new vscode.RelativePattern(dir, '*.csproj'), null, 1);
    if (found.length) return found[0].fsPath;
    const parent = path.dirname(dir);
    if (parent === dir || !vscode.workspace.getWorkspaceFolder(vscode.Uri.file(parent))) return undefined;
    dir = parent;
  }
}

/** Runs `dotnet build|clean` (rebuild = build --no-incremental) as a VS Code task; resolves with the exit code. */
function runTask(verb, project, configuration) {
  const args = verb === 'rebuild' ? ['build', project, '--no-incremental'] : [verb, project];
  args.push('-c', configuration);
  const task = new vscode.Task(
    { type: 'dotnetRun', verb },
    vscode.TaskScope.Workspace,
    `${verb} ${path.basename(project)} (${configuration})`,
    '.NET Run',
    new vscode.ProcessExecution('dotnet', args),
    '$msCompile',
  );
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Silent, clear: true };
  return new Promise((resolve) => {
    const sub = vscode.tasks.onDidEndTaskProcess((e) => {
      if (e.execution.task.name !== task.name) return;
      sub.dispose();
      if (e.exitCode !== 0) vscode.window.showErrorMessage(`${task.name} failed.`);
      resolve(e.exitCode ?? 1);
    });
    vscode.tasks.executeTask(task).then(undefined, () => { sub.dispose(); resolve(1); });
  });
}

function msbuildProperty(project, property, configuration) {
  return new Promise((resolve, reject) =>
    cp.execFile('dotnet', ['msbuild', project, `-getProperty:${property}`, `-p:Configuration=${configuration}`], (err, out) =>
      err ? reject(err) : resolve(out.trim()),
    ),
  );
}

/** Stops processes started from this project's bin folder so they don't lock the build output. */
function killRunning(project) {
  if (process.platform !== 'win32') return Promise.resolve();
  const bin = path.join(path.dirname(project), 'bin') + path.sep;
  const script = `Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith('${bin.replace(/'/g, "''")}', 'OrdinalIgnoreCase') } | Stop-Process -Force`;
  return new Promise((resolve) => cp.execFile('powershell', ['-NoProfile', '-Command', script], () => resolve(undefined)));
}

/** Splits a command line into args, honouring double quotes. */
function splitArgs(line) {
  return [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
}

// ---- Go to Implementation (incl. DI registrations) ----

const TYPE_KINDS = [vscode.SymbolKind.Class, vscode.SymbolKind.Struct, vscode.SymbolKind.Interface];

/** Deepest class/struct/interface symbol containing the position. */
async function containingType(uri, position) {
  /** @type {vscode.DocumentSymbol[] | undefined} */
  const symbols = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri);
  let found;
  const walk = (list) => {
    for (const s of list ?? []) {
      if (!s.range.contains(position)) continue;
      if (TYPE_KINDS.includes(s.kind)) found = s;
      walk(s.children);
    }
  };
  walk(symbols);
  return found ? { name: found.name.replace(/<.*$/, ''), kind: found.kind } : undefined;
}

/** First index after the parenthesised argument list starting at `open` (or text end). */
function closingParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i + 1;
  }
  return text.length;
}

const simpleName = (n) => n.trim().replace(/<.*$/, '').split('.').pop();

/**
 * Scans *.cs files for DI registrations: Add/TryAdd[Keyed]{Singleton,Scoped,Transient}<TService[, TImpl]>(...)
 * and AddHostedService<T>(). Factory lambdas map to the types they create or resolve (new T(...), GetRequiredService<T>()).
 */
async function findRegistrations() {
  const registrations = [];
  const callRegex = /\b(?:Try)?Add(?:Keyed)?(Singleton|Scoped|Transient|HostedService)\s*<\s*([\w.]+)\s*(?:,\s*([\w.]+)\s*)?>\s*\(/g;
  const factoryRegex = /\bnew\s+([\w.]+)\s*[({]|\bGet(?:Required)?(?:Keyed)?Service\s*<\s*([\w.]+)\s*>/g;
  for (const uri of await vscode.workspace.findFiles('**/*.cs', EXCLUDE)) {
    const text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8');
    if (!/Add|TryAdd/.test(text)) continue;
    for (const m of text.matchAll(callRegex)) {
      const open = m.index + m[0].length - 1;
      const args = text.slice(open, closingParen(text, open));
      const service = simpleName(m[2]);
      const impls = new Set([simpleName(m[3] ?? m[2])]);
      if (!m[3]) for (const f of args.matchAll(factoryRegex)) impls.add(simpleName(f[1] ?? f[2]));
      const lifetime = m[1] === 'HostedService' ? 'Hosted' : m[1];
      registrations.push({ service, impls, lifetime, uri, position: positionAt(text, m.index), text: m[0].slice(0, -1) });
    }
  }
  return registrations;
}

function positionAt(text, offset) {
  const before = text.slice(0, offset);
  const line = (before.match(/\n/g) ?? []).length;
  return new vscode.Position(line, offset - (before.lastIndexOf('\n') + 1));
}

/** True if the symbol at the position is an interface or is declared in an interface. */
async function isInterfaceSymbol(uri, position) {
  const defs = await vscode.commands.executeCommand('vscode.executeDefinitionProvider', uri, position);
  const def = (defs ?? []).map(toLocation)[0];
  if (!def || !inWorkspace(def.uri)) return false;
  return (await containingType(def.uri, def.range.start))?.kind === vscode.SymbolKind.Interface;
}

/** Source file in the workspace (not decompiled/metadata sources such as IEnumerable). */
const inWorkspace = (uri) =>
  uri.scheme === 'file' && !!vscode.workspace.getWorkspaceFolder(uri) && !/[\\/](bin|obj)[\\/]/i.test(uri.fsPath);

const toLocation = (l) => ('targetUri' in l ? new vscode.Location(l.targetUri, l.targetSelectionRange ?? l.targetRange) : l);

async function goToImplementation() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== 'csharp') {
    return vscode.commands.executeCommand('editor.action.goToImplementation');
  }
  const { document, selection } = editor;
  const position = selection.active;
  const wordRange = document.getWordRangeAtPosition(position);
  const word = wordRange ? document.getText(wordRange) : '';

  const [implsRaw, defsRaw, registrations] = await Promise.all([
    vscode.commands.executeCommand('vscode.executeImplementationProvider', document.uri, position),
    vscode.commands.executeCommand('vscode.executeDefinitionProvider', document.uri, position),
    findRegistrations(),
  ]);
  /** @type {vscode.Location[]} */
  const impls = (implsRaw ?? []).map(toLocation);
  const def = (defsRaw ?? []).map(toLocation)[0];

  // Service type = the interface/class the symbol is declared in (or the type itself).
  let service = word;
  let isMember = false;
  if (def) {
    const owner = await containingType(def.uri, def.range.start);
    if (owner && owner.name !== word) { service = owner.name; isMember = true; }
  }
  const serviceRegs = registrations.filter((r) => r.service === service);

  /** @type {(vscode.QuickPickItem & {location?: vscode.Location, registered?: boolean})[]} */
  const items = [];
  for (const loc of impls) {
    const owner = await containingType(loc.uri, loc.range.start);
    const className = owner?.name ?? path.basename(loc.uri.fsPath, '.cs');
    const regs = registrations.filter((r) => r.impls.has(className) && (r.service === service || r.service === className));
    const forService = regs.filter((r) => r.service === service);
    const shown = forService.length ? forService : regs;
    items.push({
      label: `$(${isMember ? 'symbol-method' : 'symbol-class'}) ${isMember ? `${className}.${word}` : className}`,
      description: `${vscode.workspace.asRelativePath(loc.uri)}:${loc.range.start.line + 1}`,
      detail: shown.length
        ? `$(plug) ${shown.map((r) => `${r.lifetime} as ${r.service} · ${path.basename(r.uri.fsPath)}:${r.position.line + 1}`).join(', ')}`
        : undefined,
      location: loc,
      registered: forService.length > 0,
    });
  }
  items.sort((a, b) => Number(b.registered) - Number(a.registered) || a.label.localeCompare(b.label));

  if (items.length === 0 && serviceRegs.length === 0) {
    return vscode.window.showInformationMessage(`No implementations found for '${word}'.`);
  }
  if (items.length === 1) return reveal(/** @type {vscode.Location} */ (items[0].location));

  if (serviceRegs.length) {
    items.push({ label: `DI registrations of ${service}`, kind: vscode.QuickPickItemKind.Separator });
    for (const r of serviceRegs) {
      items.push({
        label: `$(plug) ${r.text}`,
        description: `${vscode.workspace.asRelativePath(r.uri)}:${r.position.line + 1}`,
        location: new vscode.Location(r.uri, r.position),
      });
    }
  }
  if (items.filter((i) => i.location).length === 1) return reveal(/** @type {vscode.Location} */ (items.find((i) => i.location)?.location));

  const picked = await vscode.window.showQuickPick(items, {
    title: `Implementations of ${isMember ? `${service}.${word}` : service}`,
    placeHolder: 'Choose where to navigate',
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (picked?.location) await reveal(picked.location);
}

async function reveal(location) {
  const editor = await vscode.window.showTextDocument(location.uri);
  editor.selection = new vscode.Selection(location.range.start, location.range.start);
  editor.revealRange(location.range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

function deactivate() {}

module.exports = { activate, deactivate };
