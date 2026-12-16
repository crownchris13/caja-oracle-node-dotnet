using System.Text.Json;
using CajaApi.Models;
using Microsoft.EntityFrameworkCore;

namespace CajaApi.Data;

/// <summary>
/// El DbContext es la "sesión" de EF Core con la base: sabe qué tablas
/// hay (DbSet) y guarda los cambios con SaveChanges.
///
/// Aquí también está la AUDITORÍA: al guardar, revisamos el
/// ChangeTracker (lista de entidades nuevas o modificadas) y escribimos
/// filas en cash_audits en la MISMA transacción. Hace el papel que en
/// Oracle cumple el trigger trg_cash_movements_audit.
/// </summary>
public class CajaDbContext(DbContextOptions<CajaDbContext> options) : DbContext(options)
{
    public DbSet<CashDay> CashDays => Set<CashDay>();
    public DbSet<CashMovement> CashMovements => Set<CashMovement>();
    public DbSet<CashAudit> CashAudits => Set<CashAudit>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<CashDay>(day =>
        {
            day.ToTable("cash_days", table =>
            {
                table.HasCheckConstraint("ck_cash_days_opening", "opening_cents >= 0");
                table.HasCheckConstraint("ck_cash_days_closed",
                    "state = 'Open' OR (closed_by IS NOT NULL AND closed_at IS NOT NULL AND counted_cents IS NOT NULL)");
            });
            day.Property(d => d.Id).HasColumnName("id");
            day.Property(d => d.InstitutionId).HasColumnName("institution_id");
            day.Property(d => d.BusinessDate).HasColumnName("business_date");
            day.Property(d => d.State).HasColumnName("state").HasConversion<string>().HasMaxLength(10);
            day.Property(d => d.OpeningCents).HasColumnName("opening_cents");
            day.Property(d => d.OpenedBy).HasColumnName("opened_by").HasMaxLength(60);
            day.Property(d => d.OpenedAt).HasColumnName("opened_at");
            day.Property(d => d.ClosedBy).HasColumnName("closed_by").HasMaxLength(60);
            day.Property(d => d.ClosedAt).HasColumnName("closed_at");
            day.Property(d => d.CountedCents).HasColumnName("counted_cents");
            day.Property(d => d.ExpectedCents).HasColumnName("expected_cents");
            day.Property(d => d.Version).HasColumnName("version").IsConcurrencyToken();
            day.Property(d => d.OpenInstitutionId)
                .HasColumnName("open_institution_id")
                .HasComputedColumnSql("CASE WHEN state = 'Open' THEN institution_id END", stored: true);

            day.HasIndex(d => new { d.InstitutionId, d.BusinessDate }).IsUnique().HasDatabaseName("uq_cash_days_inst_date");
            day.HasIndex(d => d.OpenInstitutionId).IsUnique().HasDatabaseName("ux_cash_days_one_open");
        });

        modelBuilder.Entity<CashMovement>(movement =>
        {
            movement.ToTable("cash_movements", table =>
                table.HasCheckConstraint("ck_cash_movements_amount", "amount_cents > 0"));
            movement.Property(m => m.Id).HasColumnName("id");
            movement.Property(m => m.InstitutionId).HasColumnName("institution_id");
            movement.Property(m => m.CashDayId).HasColumnName("cash_day_id");
            movement.Property(m => m.Kind).HasColumnName("kind").HasConversion<string>().HasMaxLength(10);
            movement.Property(m => m.Method).HasColumnName("method").HasConversion<string>().HasMaxLength(10);
            movement.Property(m => m.AmountCents).HasColumnName("amount_cents");
            movement.Property(m => m.Concept).HasColumnName("concept").HasMaxLength(200);
            movement.Property(m => m.State).HasColumnName("state").HasConversion<string>().HasMaxLength(10);
            movement.Property(m => m.RegisteredBy).HasColumnName("registered_by").HasMaxLength(60);
            movement.Property(m => m.RegisteredAt).HasColumnName("registered_at");
            movement.Property(m => m.VoidedBy).HasColumnName("voided_by").HasMaxLength(60);
            movement.Property(m => m.VoidedAt).HasColumnName("voided_at");
            movement.Property(m => m.VoidReason).HasColumnName("void_reason").HasMaxLength(400);

            // Restrict: no se puede borrar una caja que tenga movimientos.
            movement.HasOne(m => m.CashDay).WithMany(d => d.Movements)
                .HasForeignKey(m => m.CashDayId).OnDelete(DeleteBehavior.Restrict)
                .HasConstraintName("fk_cash_movements_day");
            movement.HasIndex(m => new { m.CashDayId, m.State, m.Method }).HasDatabaseName("ix_cash_movements_day");
        });

        modelBuilder.Entity<CashAudit>(audit =>
        {
            audit.ToTable("cash_audits");
            audit.Property(a => a.Id).HasColumnName("id");
            audit.Property(a => a.CashDayId).HasColumnName("cash_day_id");
            audit.Property(a => a.CashMovementId).HasColumnName("cash_movement_id");
            audit.Property(a => a.Action).HasColumnName("action").HasMaxLength(30);
            audit.Property(a => a.Changes).HasColumnName("changes");
            audit.Property(a => a.CreatedAt).HasColumnName("created_at");
            audit.HasIndex(a => new { a.CashDayId, a.CreatedAt }).HasDatabaseName("ix_cash_audits_day");
        });
    }

    public override async Task<int> SaveChangesAsync(CancellationToken cancellationToken = default)
    {
        var pending = CollectAuditableChanges();
        if (pending.Count == 0)
        {
            return await base.SaveChangesAsync(cancellationToken);
        }

        // Los ids de las filas nuevas se conocen recién después del INSERT,
        // así que guardamos en dos pasos dentro de una sola transacción.
        var ownsTransaction = Database.CurrentTransaction is null;
        await using var transaction = ownsTransaction ? await Database.BeginTransactionAsync(cancellationToken) : null;

        var affected = await base.SaveChangesAsync(cancellationToken);
        var now = DateTime.UtcNow;
        foreach (var change in pending)
        {
            CashAudits.Add(change.ToAudit(now));
        }
        await base.SaveChangesAsync(cancellationToken);

        if (transaction is not null)
        {
            await transaction.CommitAsync(cancellationToken);
        }
        return affected;
    }

    private List<PendingAudit> CollectAuditableChanges()
    {
        var changes = new List<PendingAudit>();
        foreach (var entry in ChangeTracker.Entries())
        {
            if (entry.Entity is CashDay day && entry.State is EntityState.Added or EntityState.Modified)
            {
                var action = entry.State == EntityState.Added ? "DAY_OPENED"
                    : day.State == CashDayState.Closed ? "DAY_CLOSED" : "DAY_UPDATED";
                // Solo auditamos si realmente cambió algo más que la versión.
                if (action == "DAY_UPDATED")
                {
                    continue;
                }
                changes.Add(new PendingAudit(day, null, action));
            }
            else if (entry.Entity is CashMovement movement && entry.State is EntityState.Added or EntityState.Modified)
            {
                var action = entry.State == EntityState.Added ? "MOVEMENT_CREATED"
                    : movement.State == MovementState.Voided ? "MOVEMENT_VOIDED" : "MOVEMENT_UPDATED";
                changes.Add(new PendingAudit(null, movement, action));
            }
        }
        return changes;
    }

    private sealed record PendingAudit(CashDay? Day, CashMovement? Movement, string Action)
    {
        /// <summary>Guarda tildes y ñ tal cual ("Pensión") en vez de "Pensión". Es para la base, no para HTML.</summary>
        private static readonly JsonSerializerOptions AuditJsonOptions = new()
        {
            Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
        };

        public CashAudit ToAudit(DateTime now)
        {
            object details = Movement is not null
                ? new { kind = Movement.Kind.ToString(), method = Movement.Method.ToString(), amount_cents = Movement.AmountCents, concept = Movement.Concept, reason = Movement.VoidReason }
                : new { opening_cents = Day!.OpeningCents, counted_cents = Day.CountedCents, expected_cents = Day.ExpectedCents, by = Day.ClosedBy ?? Day.OpenedBy };

            return new CashAudit
            {
                CashDayId = Movement?.CashDayId ?? Day!.Id,
                CashMovementId = Movement?.Id,
                Action = Action,
                Changes = JsonSerializer.Serialize(details, AuditJsonOptions),
                CreatedAt = now,
            };
        }
    }
}
