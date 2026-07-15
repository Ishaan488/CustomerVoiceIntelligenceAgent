/**
 * Taxonomy store — Section 3.2
 *
 * Seeds the taxonomy table with ~8-12 canonical themes per category.
 * Since we use the Amazon Appliances category, we define themes
 * that are relevant to general appliance reviews.
 *
 * The taxonomy is versioned: new versions are created when themes
 * are added/merged, keeping historical comparisons valid.
 *
 * Usage: pnpm --filter @cvia/pipeline run seed-taxonomy
 */

import { getDb, closeDb } from "../db/connection.js";
import { initializeSchema } from "../db/schema.js";

/**
 * Canonical themes per product category.
 * These are seeded as version 1 of the taxonomy.
 *
 * Since Amazon's "Appliances" category covers a broad range
 * (kitchen appliances, home appliances, HVAC, etc.), we define
 * themes that are common across appliance reviews.
 */
const TAXONOMY_SEED: Record<string, { theme: string; description: string }[]> = {
  Appliances: [
    {
      theme: "build_quality",
      description: "Durability, materials, construction quality, and overall build of the product",
    },
    {
      theme: "performance",
      description: "How well the product performs its core function (heating, cooling, cleaning, etc.)",
    },
    {
      theme: "noise_level",
      description: "Noise, vibration, and sound-related feedback during operation",
    },
    {
      theme: "ease_of_use",
      description: "User-friendliness, controls, setup simplicity, and learning curve",
    },
    {
      theme: "price_value",
      description: "Value for money, pricing fairness, cost-effectiveness",
    },
    {
      theme: "energy_efficiency",
      description: "Power consumption, energy savings, eco-friendliness",
    },
    {
      theme: "size_fit",
      description: "Physical dimensions, fitting in space, weight, portability",
    },
    {
      theme: "installation",
      description: "Installation process, setup difficulty, included instructions",
    },
    {
      theme: "after_sales_service",
      description: "Customer support, warranty claims, service responsiveness",
    },
    {
      theme: "packaging_delivery",
      description: "Packaging quality, shipping condition, delivery experience",
    },
    {
      theme: "safety",
      description: "Safety features, hazards, concerns about safe operation",
    },
    {
      theme: "design_aesthetics",
      description: "Visual appearance, color, style, modern design",
    },
    {
      theme: "durability_longevity",
      description: "Long-term reliability, product lifespan, wear over time",
    },
    {
      theme: "cleaning_maintenance",
      description: "Ease of cleaning, maintenance requirements, filter/part replacement",
    },
  ],
};

export function seedTaxonomy(): void {
  console.log("╔════════════════════════════════════════════════════════════╗");
  console.log("║  Taxonomy Seed — Section 3.2                             ║");
  console.log("╚════════════════════════════════════════════════════════════╝");
  console.log();

  initializeSchema();
  const db = getDb();

  // Check if taxonomy already seeded
  const existingCount = db
    .prepare("SELECT COUNT(*) as count FROM taxonomy")
    .get() as { count: number };

  if (existingCount.count > 0) {
    console.log(`ℹ  Taxonomy already has ${existingCount.count} entries. Skipping seed.`);
    console.log("   To re-seed, delete existing taxonomy entries first.");
    closeDb();
    return;
  }

  const insertStmt = db.prepare(`
    INSERT INTO taxonomy (category, theme, description, version, is_active)
    VALUES (@category, @theme, @description, 1, 1)
  `);

  const insertAll = db.transaction(() => {
    let total = 0;
    for (const [category, themes] of Object.entries(TAXONOMY_SEED)) {
      console.log(`\n📂 Category: ${category} (${themes.length} themes)`);
      for (const { theme, description } of themes) {
        insertStmt.run({ category, theme, description });
        console.log(`   ✅ ${theme}`);
        total++;
      }
    }
    return total;
  });

  const total = insertAll();

  console.log("\n" + "═".repeat(60));
  console.log(`📊 Seeded ${total} taxonomy entries (version 1)`);
  console.log("═".repeat(60));

  closeDb();
  console.log("\n✅ Taxonomy seed complete!");
}

// Run if invoked directly
seedTaxonomy();
