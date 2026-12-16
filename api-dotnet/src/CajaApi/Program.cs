using System.Text.Json.Serialization;
using CajaApi.Data;
using CajaApi.Services;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.EntityFrameworkCore;

var builder = WebApplication.CreateBuilder(args);

// Claves locales fuera de Git: appsettings.Local.json (está en .gitignore)
// o la variable de entorno ConnectionStrings__Caja.
builder.Configuration.AddJsonFile("appsettings.Local.json", optional: true, reloadOnChange: false);

builder.Services
    .AddControllers()
    // Acepta y devuelve enums como texto ("INCOME", "CASH"), sin importar mayúsculas.
    .AddJsonOptions(o => o.JsonSerializerOptions.Converters.Add(new JsonStringEnumConverter()));

builder.Services.AddDbContext<CajaDbContext>(options =>
{
    var connectionString = builder.Configuration.GetConnectionString("Caja") ?? "";
    // Versión fija: así la app no necesita conectarse a MySQL para arrancar.
    options.UseMySql(connectionString, new MySqlServerVersion(new Version(8, 0, 36)));
});
builder.Services.AddScoped<CajaService>();
builder.Services.AddSingleton(TimeProvider.System);

var app = builder.Build();

// Manejo central de errores: CajaException → su código HTTP con un
// cuerpo { "error": "..." } igual al de la API de Node. Cualquier otro
// error → 500 sin detalles internos.
app.UseExceptionHandler(errorApp => errorApp.Run(async context =>
{
    var error = context.Features.Get<IExceptionHandlerFeature>()?.Error;
    var (status, message) = error is CajaException caja
        ? (caja.StatusCode, caja.Message)
        : (StatusCodes.Status500InternalServerError, "Error interno. Revise los registros del servidor.");
    context.Response.StatusCode = status;
    await context.Response.WriteAsJsonAsync(new { error = message });
}));

app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.MapControllers();

app.Run();

/// <summary>Visible para las pruebas (WebApplicationFactory).</summary>
public partial class Program;
