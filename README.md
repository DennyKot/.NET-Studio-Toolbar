# .NET Studio Toolbar

Adds Visual Studio-like buttons to the editor title bar (top right):
profile picker, **Run** (no debug), **Debug**, and while debugging **Pause/Continue**, **Restart**, **Stop**.
The selected profile is also shown in the status bar.

Profiles are the `launch.json` configurations plus every runnable `.csproj` (`OutputType` Exe/WinExe)
and its `Properties/launchSettings.json` profiles. Launching uses the C# Dev Kit `dotnet` debugger.

More features:
- **Debug / Release** switch in the status bar; used by Run/Debug and Build. Debug uses the C# Dev Kit
  `dotnet` debugger; other configurations build with `dotnet build -c <cfg>` and launch via `coreclr`.
  Tests always run in Debug (C# Dev Kit has no configuration option for them).
- **Build** button, plus **Rebuild / Clean** in the `...` menu, for the project of the active file
  (falls back to the startup project).
- Before build/run, processes started from the project's `bin` folder are stopped so they can't lock the DLLs.
- **Edit Arguments / Environment Variables** (`...` menu) stores `commandLineArgs` and `environmentVariables`
  in `Properties/launchSettings.json`, as Visual Studio does (comments in that file are not preserved).
- In test files: **Run / Debug tests in file**, **Rerun failed tests**, **Run with coverage** buttons, plus
  **Run All Tests | Debug All Tests** CodeLens above each test class and **Run Test | Debug Test** above each
  test method (a `[Theory]` runs all its cases). These open the Testing view, unlike the gutter ▷ icons.

**Go to Implementation (incl. DI)** — `Ctrl+F12` / `Ctrl+Shift+F12` or the editor context menu in C# files.
On an interface (e.g. `IPointerService`) or an interface member (e.g. `IPointerService.MoveTo`, also at call
sites) it lists the implementations (methods for members). Implementations registered in DI for that service
come first and show their lifetime and registration (`Singleton as IPointerService · App.xaml.cs:61`); the
picker also lists the `Add*<...>` registrations themselves. A single target opens directly.
**Shift+click** on an interface or interface member does the same (e.g. shift+click `MoveTo` on
`IPointerService` → `PointerService.MoveTo`); elsewhere shift+click still extends the selection.
Disable with `dotnetRun.shiftClickGoToImplementation`.
Try it on the files in [samples/](samples/); [samples/README.md](samples/README.md) lists what each case should do.
That project isn't in `Jarvis.sln`; if C# Dev Kit doesn't load it, use the real `IPointerService` in `src/` instead.
Registrations are found by scanning `*.cs` for `[Try]Add[Keyed]{Singleton,Scoped,Transient}<TService[, TImpl]>`
and `AddHostedService<T>`; factory lambdas map to the types they `new` or resolve via `GetRequiredService<T>()`.

**Test session window (like ReSharper's Unit Test Sessions):** whenever tests start — from these buttons,
gutter ▷ icons or Test Explorer — the **Testing** view (side bar) and **Test Results** panel (live tree of the
run with output) open automatically, and the explorer follows/reveals the test currently running.
This only changes defaults of VS Code's built-in `testing.*` settings (`openTesting`,
`automaticallyOpenTestResults`, `followRunningTest`, `alwaysRevealTestOnStateChange`), so user settings still win.

Also starts test discovery the first time a test file (`[Fact]`, `[Test]`, `[TestMethod]`, ...) is opened,
so the gutter ▷ run-test icons appear without opening the Testing view first.

## Install
Command Palette → **Developer: Install Extension from Location...** → select this folder → reload window.
No build step; edit `extension.js` and run **Developer: Reload Window** to apply changes.
