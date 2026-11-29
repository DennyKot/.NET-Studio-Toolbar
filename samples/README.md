# Samples

Open the repo root in VS Code (with C# Dev Kit) and try the toolbar on these projects.

| Case | Where | Expected |
|---|---|---|
| Startup profiles | `Demo.App` | Profile picker lists `Demo.App` and `Demo.App (Production)` from `launchSettings.json` |
| Run / Debug / Build | `Demo.App/Program.cs` | Title-bar buttons run, debug and build the project |
| Edit arguments | `...` menu | Edits `commandLineArgs` / `environmentVariables` in `launchSettings.json` |
| Go to Implementation (DI) | `IPointerService` in `Services.cs`, `pointer.MoveTo` in `Program.cs` | `Ctrl+F12` lists `PointerService` first with `Singleton as IPointerService · Program.cs:6`, then the `AddSingleton` registration |
| Several DI implementations | `INotifier` | `ConsoleNotifier` (Transient) and `EmailNotifier` (Scoped) both listed |
| Test buttons and CodeLens | `Demo.Tests/PointerServiceTests.cs` | Run/Debug/Rerun failed/Coverage buttons; CodeLens above class and methods. The last test fails on purpose |
