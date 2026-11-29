using Demo.App;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

var builder = Host.CreateApplicationBuilder(args);
builder.Services.AddSingleton<IPointerService, PointerService>();
builder.Services.AddTransient<INotifier, ConsoleNotifier>();
builder.Services.AddScoped<INotifier, EmailNotifier>();

using var host = builder.Build();
var pointer = host.Services.GetRequiredService<IPointerService>();

pointer.MoveTo(10, 20);
Console.WriteLine($"Pointer at {pointer.X},{pointer.Y} (args: {string.Join(' ', args)})");
