using Microsoft.EntityFrameworkCore;
using System.IO;
using Microsoft.Extensions.Options;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddDbContext<AppDbContext>(options =>
    options.UseSqlite(builder.Configuration.GetConnectionString("Default")));

builder.Services.AddEndpointsApiExplorer();

var app = builder.Build();

app.UseDefaultFiles();
app.UseStaticFiles();

using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<AppDbContext>();
    // If there are no applied migrations (fresh dev setup or switched from EnsureCreated),
    // reset SQLite file to align with migrations.
    if (!db.Database.GetAppliedMigrations().Any())
    {
        try
        {
            var cs = app.Configuration.GetConnectionString("Default") ?? "Data Source=app.db";
            var dataSource = cs.Split('=', 2).Last().Trim();
            if (File.Exists(dataSource)) File.Delete(dataSource);
        }
        catch { }
    }
    db.Database.Migrate();
    if (!db.Users.Any())
    {
        db.Users.AddRange(
            new User { Name = "Tayeb", FullName = "طیب" , Age = 28, City = "تهران", Bio = "توسعه‌دهنده نرم‌افزار" },
            new User { Name = "Sara", FullName = "سارا", Age = 25, City = "شیراز", Bio = "دانشجوی هوش مصنوعی" }
        );
        db.SaveChanges();
    }
}

app.MapGet("/api/users/{name}", async (string name, AppDbContext db) =>
{
    var user = await db.Users.AsNoTracking()
        .FirstOrDefaultAsync(u => u.Name.ToLower() == name.ToLower());
    return user is not null ? Results.Ok(user) : Results.NotFound();
});

app.MapGet("/api/speech/token", (IConfiguration config) =>
{
    var region = config["Speech:Region"];
    var key = config["Speech:Key"];
    if (string.IsNullOrWhiteSpace(region) || string.IsNullOrWhiteSpace(key))
        return Results.BadRequest(new { error = "Speech config missing" });
    // For simplicity, return key/region; in production, use a token service
    return Results.Ok(new { region, key });
});

app.Run();

public class User
{
    public int Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public string FullName { get; set; } = string.Empty;
    public int Age { get; set; }
    public string City { get; set; } = string.Empty;
    public string Bio { get; set; } = string.Empty;
}

public class AppDbContext : DbContext
{
    public AppDbContext(DbContextOptions<AppDbContext> options) : base(options) { }
    public DbSet<User> Users => Set<User>();
}
