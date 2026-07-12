-- Step 1: Mobile_specs schema creation
CREATE SCHEMA IF NOT EXISTS mobile_specs;

COMMENT ON SCHEMA mobile_specs IS 
'PURPOSE: Core domain schema for the TechAdvisor application, designed to store structured mobile phone specifications and related metadata.

 SCOPE: Contains normalized tables for phone models, hardware specifications (chipsets, cameras, displays), software features, media assets, and lookup definitions.

 AI GOVERNANCE:
 - User-Facing AI: READ-ONLY access. Used for question answering and similarity search queries.
 - Admin AI: Restricted WRITE access via FastAPI. Assists with data ingestion and validation but requires "Human-in-the-Loop" approval for all data commits.
 - DDL Operations: Strictly reserved for human administrators.

 DATA MODEL:
 - Structural Elements: Tables and constraints are manually managed.
 - Content Evolution: New features (e.g., new sensors) are handled via INSERT operations into Lookup and Junction tables, supporting AI-assisted growth without schema changes.

 GLOBAL CONTEXT (SYSTEM CONSTANTS):
 - Currency: INR (Indian Rupee).
 - Length Units: Millimeters (mm).
 - Weight Units: Grams (g).
 - Memory Units: Gigabytes (GB) for RAM and Storage.
 - Date Format: ISO 8601 (YYYY-MM-DD).

 SAFETY PROTOCOL:
 - DDL (ALTER/DROP): FORBIDDEN for all AI agents.
 - DML (INSERT/UPDATE): Allowed only through validated API workflows enforced by the "ai_operation_rules" table.';

-- Verify schema creation
SELECT schema_name 
FROM information_schema.schemata 
WHERE schema_name = 'mobile_specs';


-- Step 2: Update_at Trigger Function
CREATE OR REPLACE FUNCTION trigger_set_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION trigger_set_timestamp() IS 
'PURPOSE: Utility function to enforce data integrity on temporal columns.
 SCOPE: Automatically executes on every UPDATE operation across all tables with an "updated_at" column.
 
 LOGIC: 
 - Trigger Timing: BEFORE UPDATE.
 - Trigger Level: FOR EACH ROW.
 - Intercepts the row before commit.
 - Overwrites "updated_at" with the current server timestamp (NOW()).
 
 AI GOVERNANCE:
 - READ-ONLY: Admin AI must be aware this exists but MUST NOT modify or remove it.
 - BEHAVIOR: Admin AI should not manually set "updated_at" in its UPDATE queries; the database handles it automatically.
 
 SAFETY PROTOCOL:
 - DDL Protection: Core system function. Modification requires "Supreme Admin" privileges.';


-- Step 3: Brands Table
-- This table is in PUBLIC schema because it's shared across all product types
CREATE TABLE public.brands (
    brand_id SERIAL PRIMARY KEY,
    brand_name VARCHAR(100) NOT NULL UNIQUE,
    official_website VARCHAR(255),
    country VARCHAR(50),
    logo_url VARCHAR(255),
    founded_year INTEGER,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Add constraint to ensure founded_year is realistic
    CONSTRAINT chk_founded_year CHECK (founded_year >= 1800 AND founded_year <= EXTRACT(YEAR FROM CURRENT_DATE))
);

-- Create the trigger for auto-updating updated_at 
CREATE TRIGGER set_brands_timestamp 
   BEFORE UPDATE ON public.brands
   FOR EACH ROW 
   EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE DOCUMENTATION
COMMENT ON TABLE public.brands IS 
'PURPOSE: The master registry of all mobile device manufacturers (e.g., Samsung, Apple, Sony).

 SCOPE: Shared public table referenced by all product schemas (mobile_specs, etc.). Acts as the "Source of Truth" for brand identity.

 AI GOVERNANCE:
 - User AI: READ-ONLY. Used for filtering phones by brand and retrieving brand metadata (logos, country).
 - Admin AI: RESTRICTED WRITE. 
   - MUST search for existing brands first (fuzzy match).
   - MUST NOT auto-generate duplicate brands (e.g., "OnePlus" vs "One Plus").
   - New brand insertion requires Human-in-the-Loop approval.

 DATA MODEL:
 - Relationship: One-to-Many with mobile_specs.phones (One brand -> Many phones).
 - Key Constraint: brand_name must be UNIQUE.

 SAFETY PROTOCOL:
 - Deletion: RESTRICTED. Deleting a brand cascades to all its phones. Strictly forbidden for AI agents.';

-- COLUMN DOCUMENTATION
COMMENT ON COLUMN public.brands.brand_id IS 
'DEFINITION: Primary Key. System-generated unique identifier.
 LOGIC: Use this ID for all Foreign Key references in the "phones" table. Do not rely on brand_name for relationships.';

COMMENT ON COLUMN public.brands.brand_name IS 
'DEFINITION: Official marketing name of the manufacturer.
 CONSTRAINTS: Must be Unique. Case-sensitive storage, but typically Title Case.
 AI LOGIC: This is the PRIMARY KEY for Vector Search matching. When a user asks about "Galaxy phones", map "Galaxy" -> "Samsung" via this column.';

COMMENT ON COLUMN public.brands.official_website IS 
'DEFINITION: Official brand landing page URL.
 FORMAT: Valid HTTP/HTTPS URL.
 AI LOGIC: Used by Admin AI as a primary source for verifying new model launches.';

COMMENT ON COLUMN public.brands.country IS 
'DEFINITION: Country of origin or corporate headquarters.
 EXAMPLE: "South Korea" (Samsung), "USA" (Apple), "China" (Xiaomi).
 AI LOGIC: Critical for answering region-based queries like "Show me non-Chinese phones".';

COMMENT ON COLUMN public.brands.logo_url IS 
'DEFINITION: CDN URL to the brand''s official logo (SVG/PNG).
 AI LOGIC: UI display asset only. Admin AI should not attempt to generate or interpret this image content.';

COMMENT ON COLUMN public.brands.founded_year IS 
'DEFINITION: Year the company was established.
 UNIT: Year (YYYY) integer.
 CONSTRAINTS: Check constraint enforces 1800 <= Year <= Current Year.
 AI LOGIC: Contextual metadata for queries like "oldest phone brands".';
-- Create index on country for filtering by region
CREATE INDEX idx_brands_country ON public.brands(country);

-- Verify table creation
SELECT table_schema, table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_name = 'brands' AND table_schema = 'public'
ORDER BY ordinal_position;


-- Step 4: Chipset Table
CREATE TABLE mobile_specs.chipsets (
    chipset_id SERIAL PRIMARY KEY,
    chipset_name VARCHAR(100) NOT NULL UNIQUE,
    
    -- CPU Information
    cpu_architecture VARCHAR(50),  -- e.g., "ARMv9", "ARMv8.2"
    fabrication_node SMALLINT,  -- in nanometers (7, 5, 4, 3, etc.)
    number_of_cores SMALLINT,
    cpu_high_performance VARCHAR(50),  -- e.g., "1x Cortex-X4 @ 3.3GHz"
    cpu_performance_cores VARCHAR(100),  -- e.g., "3x Cortex-A720 @ 3.15GHz"
    cpu_efficiency_cores VARCHAR(100),  -- e.g., "4x Cortex-A520 @ 2.27GHz"
    cpu_clock_speed DECIMAL(5,2),  -- in GHz (e.g., 3.36)
    
    -- GPU Information
    gpu_name VARCHAR(100),
    gpu_architecture VARCHAR(50),
    gpu_unit_count SMALLINT,
    gpu_unit_type VARCHAR(50),  -- e.g., "cores", "execution units"
    gpu_clock_speed DECIMAL(6,2),  -- in MHz (e.g., 900.00)
    
    -- NPU/AI Information (can be NULL for chipsets without NPU)
    npu_details VARCHAR(255),
    npu_tops DECIMAL(6,2),  -- NULL if no NPU
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Constraints for data quality
    CONSTRAINT chk_fabrication_node CHECK (fabrication_node > 0 AND fabrication_node <= 100),
    CONSTRAINT chk_cpu_cores CHECK (number_of_cores > 0 AND number_of_cores <= 64),
    CONSTRAINT chk_cpu_clock CHECK (cpu_clock_speed > 0 AND cpu_clock_speed <= 10.0),
    CONSTRAINT chk_npu_tops CHECK (npu_tops >= 0)  -- Allows NULL, blocks negative values
);

-- Create the trigger for auto-updating updated_at 
CREATE TRIGGER set_chipsets_timestamp 
   BEFORE UPDATE ON mobile_specs.chipsets
   FOR EACH ROW 
   EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.chipsets
COMMENT ON TABLE mobile_specs.chipsets IS 
'ENTITY: The master registry of Mobile Processors (SoCs) containing CPU, GPU, and NPU specifications.
 RELATIONSHIP: One-to-Many with mobile_specs.phones (One chipset powers many phones).
 GOVERNANCE: RESTRICTED. 
 - Admin AI must first fuzzy-match against existing chipsets (e.g., "Snapdragon 8 Gen 3" vs "SD 8 Gen 3").
 - If a match is found, use the existing ID.
 - If strictly new, INSERT here first before linking to a phone.
 
 DATA MODEL:
 - Granularity: Stores descriptive core cluster configurations (Performance vs Efficiency) for technical comparison.
 - AI Readiness: Explicitly tracks NPU (Neural Processing Unit) performance for AI-ranking queries.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.chipsets.chipset_id IS 
'DEFINITION: Primary Key. System-generated unique identifier.
 LOGIC: Use this ID to link phones. Do not rely on string matching for joins.';

COMMENT ON COLUMN mobile_specs.chipsets.chipset_name IS 
'DEFINITION: Official marketing name of the System-on-Chip (SoC).
 EXAMPLE: "Qualcomm Snapdragon 8 Gen 3", "Apple A17 Pro", "MediaTek Dimensity 9300".
 CONSTRAINTS: Must be Unique.
 AI LOGIC: Canonical identifier for chipset comparison and normalization. Ensure naming consistency (e.g., avoid "Snapdragon 8g3").';

COMMENT ON COLUMN mobile_specs.chipsets.cpu_architecture IS 
'DEFINITION: The instruction set architecture and version.
 EXAMPLE: "ARMv9.2", "ARMv8-A".
 AI LOGIC: Determines software longevity and modern feature support (e.g., 64-bit only apps).';

COMMENT ON COLUMN mobile_specs.chipsets.fabrication_node IS 
'DEFINITION: The semiconductor manufacturing process size.
 UNIT: Nanometers (nm).
 CONSTRAINTS: Expected range 1–100 (not strictly enforced).
 AI LOGIC: Lower numbers (3nm, 4nm) indicate higher power efficiency and newer technology.';

COMMENT ON COLUMN mobile_specs.chipsets.number_of_cores IS 
'DEFINITION: Total physical CPU cores.
 UNIT: Integer count.
 EXAMPLE: 8 (Octa-core), 6 (Hexa-core).
 AI LOGIC: Basic metric for multi-tasking capability.';

COMMENT ON COLUMN mobile_specs.chipsets.cpu_high_performance IS 
'DEFINITION: Configuration of the Prime/Performance cores.
 EXAMPLE: "1x Cortex-X4 @ 3.3GHz".
 AI LOGIC: Used for single-core performance estimation.';

COMMENT ON COLUMN mobile_specs.chipsets.cpu_performance_cores IS 
'DEFINITION: Configuration of the mid-tier balanced cores.
 EXAMPLE: "3x Cortex-A720 @ 3.15GHz".
 AI LOGIC: Used alongside performance and efficiency cores to estimate sustained multi-core performance.';

COMMENT ON COLUMN mobile_specs.chipsets.cpu_efficiency_cores IS 
'DEFINITION: Configuration of the low-power efficiency cores.
 EXAMPLE: "4x Cortex-A520 @ 2.27GHz".
 AI LOGIC: Determines battery life efficiency during idle/low-load tasks.';

COMMENT ON COLUMN mobile_specs.chipsets.cpu_clock_speed IS 
'DEFINITION: Maximum frequency of the fastest core in the cluster.
 UNIT: Gigahertz (GHz).
 CONSTRAINTS: Typical maximum under 10.0 GHz.
 AI LOGIC: The standard metric for "Processor Speed" comparisons.';

COMMENT ON COLUMN mobile_specs.chipsets.gpu_name IS 
'DEFINITION: Official name of the Graphics Processing Unit.
 EXAMPLE: "Adreno 750", "Apple GPU (6-core)", "Immortalis-G720".
 AI LOGIC: Critical for "Gaming Phone" identification.';

COMMENT ON COLUMN mobile_specs.chipsets.gpu_clock_speed IS 
'DEFINITION: Operating frequency of the GPU.
 UNIT: Megahertz (MHz).
 LOGIC: Often estimated or leaked. If unknown, leave NULL.';

COMMENT ON COLUMN mobile_specs.chipsets.npu_details IS 
'DEFINITION: Marketing name or description of the AI/Neural Engine.
 EXAMPLE: "Hexagon NPU", "Apple Neural Engine (16-core)".
 AI LOGIC: Descriptive only. Do not infer performance without npu_tops.';

COMMENT ON COLUMN mobile_specs.chipsets.npu_tops IS 
'DEFINITION: AI Performance throughput (Trillions of Operations Per Second).
 UNIT: TOPS.
 CONSTRAINTS: Must be non-negative.
 AI LOGIC: The single most important metric for ranking "AI Phones". If 0 or NULL, assume no dedicated AI hardware.';

-- Verify table creation
SELECT table_schema, table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_name = 'chipsets' AND table_schema = 'mobile_specs'
ORDER BY ordinal_position;


-- Step 5: Phones Table
CREATE TABLE mobile_specs.phones (
    model_id SERIAL PRIMARY KEY,
    brand_id INTEGER NOT NULL,
    chipset_id INTEGER,  -- Can be NULL if chipset info unknown
    model_name VARCHAR(150) NOT NULL,
    model_name_lower TEXT GENERATED ALWAYS AS (LOWER(model_name)) STORED,
    launch_date DATE,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Key Constraints
    CONSTRAINT fk_phones_brand 
        FOREIGN KEY (brand_id) 
        REFERENCES public.brands(brand_id)
        ON DELETE RESTRICT   -- Can't delete brand if phones exist
        ON UPDATE CASCADE,      -- If brand_id changes, update here too
    
    CONSTRAINT fk_phones_chipset 
        FOREIGN KEY (chipset_id) 
        REFERENCES mobile_specs.chipsets(chipset_id)
        ON DELETE SET NULL      -- If chipset deleted, set to NULL
        ON UPDATE CASCADE,
    
    -- Business Logic Constraints
    CONSTRAINT chk_launch_date CHECK (launch_date >= '2000-01-01' AND launch_date <= CURRENT_DATE),
    CONSTRAINT uq_phone_brand_model UNIQUE (brand_id, model_name_lower)
);

-- Create the trigger for auto-updating updated_at 
CREATE TRIGGER set_phones_timestamp 
   BEFORE UPDATE ON mobile_specs.phones
   FOR EACH ROW 
   EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phones
COMMENT ON TABLE mobile_specs.phones IS 
'ENTITY: The central hub of the database. Represents a specific mobile phone model (e.g., "iPhone 15 Pro").
 RELATIONSHIP: 
 - Parent to: Variants, Displays, Cameras, Sensors (One Phone -> Many Parts).
 - Child of: Brands, Chipsets.
 GOVERNANCE: RESTRICTED.
 - Admin AI must verify model existence via fuzzy matching before INSERT.
 - Prevent "Model Fragmentation" (e.g., creating separate IDs for "S24 Ultra 5G" and "S24 Ultra").
 SAFETY:
 - Deletion: CRITICAL RISK. Deleting a row here wipes out ALL specifications (Variants, Cameras, etc.) via Cascade. 
 - Action: Strictly requires "Supreme Admin" approval.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phones.model_id IS 
'DEFINITION: Primary Key. The unique "DNA" of the phone in the system.
 AI LOGIC: The central anchor for all joins. All specification queries must resolve to this ID first.';

COMMENT ON COLUMN mobile_specs.phones.brand_id IS 
'DEFINITION: Foreign Key linking to the manufacturer (public.brands).
 AI LOGIC: Grouping key for queries like "Show me all Samsung phones".';

COMMENT ON COLUMN mobile_specs.phones.chipset_id IS 
'DEFINITION: Foreign Key linking to the System-on-Chip (mobile_specs.chipsets).
 LOGIC: Can be NULL if the processor is unknown at launch.
 AI CONTEXT: Critical for "Performance" comparisons. If NULL, exclude from speed-based rankings.';

COMMENT ON COLUMN mobile_specs.phones.model_name IS 
'DEFINITION: Commercial marketing name of the device.
 EXAMPLE: "Galaxy S24 Ultra", "iPhone 15", "Pixel 8".
 CONSTRAINTS: NOT NULL.
 AI LOGIC: 
 - The primary text for Vector Embeddings.
 - Normalize formatting cautiously: Prefer canonical marketing names.
 - Suffixes like "5G" should be removed ONLY if confirmed to be the same hardware model.
 - Uniqueness is enforced per brand using a case-insensitive comparison.';

COMMENT ON COLUMN mobile_specs.phones.launch_date IS 
'DEFINITION: Official market release date.
 CONSTRAINTS: Between 2000 and Current Date.
 AI LOGIC: 
 - REGION PRIORITY: Use INDIA launch date first. If unavailable, use Global launch.
 - Defines "New" vs "Old" status.
 - Used for "Time-Decay" scoring in recommendations (newer phones get slight boost).';

-- Performance Indexes
CREATE INDEX idx_phones_chipset ON mobile_specs.phones(chipset_id);
CREATE INDEX idx_phones_model_name_lower ON mobile_specs.phones(LOWER(model_name));
CREATE INDEX idx_phones_launch_date ON mobile_specs.phones(launch_date DESC);  -- DESC for "newest first" queries

-- Composite Index for brand + launch date queries (e.g., "Samsung phones newest first")
CREATE INDEX idx_phones_brand_launch ON mobile_specs.phones(brand_id, launch_date DESC);

-- Verify table creation
SELECT c.table_schema, c.table_name, c.column_name, c.data_type, c.is_nullable, tc.constraint_type, kcu.constraint_name
FROM information_schema.columns c
LEFT JOIN information_schema.key_column_usage kcu 
    ON c.table_name = kcu.table_name 
    AND c.column_name = kcu.column_name
    AND c.table_schema = kcu.table_schema
LEFT JOIN information_schema.table_constraints tc 
    ON kcu.constraint_name = tc.constraint_name
    AND kcu.table_schema = tc.table_schema
WHERE c.table_name = 'phones' 
    AND c.table_schema = 'mobile_specs'
ORDER BY c.ordinal_position;


-- Step 6: Variant table
-- Step 6.1LOOKUP TABLES FOR VARIANT
-- RAM Types Lookup
CREATE TABLE mobile_specs.lookup_ram_types (
    ram_type_id SERIAL PRIMARY KEY,
    ram_type VARCHAR(30) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_ram_types_timestamp
BEFORE UPDATE ON mobile_specs.lookup_ram_types
FOR EACH ROW
EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_ram_types
COMMENT ON TABLE mobile_specs.lookup_ram_types IS 
'ENTITY: Registry of Random Access Memory (RAM) technology standards.
 EXAMPLES: "LPDDR4X", "LPDDR5", "LPDDR5X".
 GOVERNANCE: RESTRICTED.
 - Admin AI must distinguish "Type" (Technology) from "Size" (Capacity). 
 - DO NOT INSERT values like "8GB" or "16GB" here.
 - New technology standards (e.g., "LPDDR6") can be inserted after checking for duplicates.
 RELATIONSHIP: Referenced by mobile_specs.variant (ram_type_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_ram_types.ram_type_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_ram_types.ram_type IS 
'DEFINITION: The industry standard name for the memory technology.
 EXAMPLE: "LPDDR5X", "LPDDR5".
 CONSTRAINTS: Must be Unique.
 AI LOGIC: Critical for "Performance" analysis. Newer standards (higher numbers) imply faster speeds and better battery efficiency.';

COMMENT ON COLUMN mobile_specs.lookup_ram_types.description IS 
'DEFINITION: Technical details about the standard (e.g., "Max data rate 8533 Mbps").
 AI LOGIC: Contextual background info. Not critical for search matching.';

INSERT INTO mobile_specs.lookup_ram_types (ram_type, description) VALUES
-- Current Standards
('LPDDR5X', 'LPDDR5X - Up to 8533 MT/s, latest flagship standard'),
('LPDDR5', 'LPDDR5 - Up to 6400 MT/s'),
('LPDDR4X', 'LPDDR4X - Up to 4266 MT/s'),
('LPDDR4', 'LPDDR4 - Up to 3200 MT/s'),
('LPDDR3', 'LPDDR3 - Up to 2133 MT/s (older devices)'),

-- Future Standards
('LPDDR6', 'LPDDR6 - Next-gen standard (upcoming)'),

-- Desktop/Laptop RAM (rare in phones but exists)
('DDR5', 'DDR5 RAM (used in some gaming phones)'),
('DDR4', 'DDR4 RAM (older gaming phones)'),

-- Generic
('Unknown', 'RAM type not specified')
ON CONFLICT (ram_type) DO NOTHING;

-- Storage Types Lookup
CREATE TABLE mobile_specs.lookup_storage_types (
    storage_type_id SERIAL PRIMARY KEY,
    storage_type VARCHAR(30) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_storage_types_timestamp
BEFORE UPDATE ON mobile_specs.lookup_storage_types
FOR EACH ROW
EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_storage_types
COMMENT ON TABLE mobile_specs.lookup_storage_types IS 
'ENTITY: Registry of Non-Volatile Memory (NVM) storage technology standards.
 EXAMPLES: "UFS 3.1", "UFS 4.0", "NVMe" (Apple), "eMMC 5.1".
 GOVERNANCE: RESTRICTED.
 - Admin AI must distinguish "Type" (Speed) from "Size" (Capacity).
 - DO NOT INSERT values like "128GB" or "1TB" here.
 - Critical for separating "Budget" phones (eMMC) from "Flagship" phones (UFS 4.0).
 RELATIONSHIP: Referenced by mobile_specs.variant (storage_type_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_storage_types.storage_type_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_storage_types.storage_type IS 
'DEFINITION: The industry standard name for the storage protocol.
 EXAMPLE: "UFS 4.0", "NVMe", "eMMC 5.1".
 CONSTRAINTS: Must be Unique.
 AI LOGIC: Heavily weighted in "Speed" and "Gaming" scores. "UFS" >> "eMMC".';

COMMENT ON COLUMN mobile_specs.lookup_storage_types.description IS 
'DEFINITION: Technical details about read/write capabilities.
 AI LOGIC: Descriptive context only.';

INSERT INTO mobile_specs.lookup_storage_types (storage_type, description) VALUES
-- UFS Standards (Universal Flash Storage)
('UFS 4.1', 'UFS 4.1 - Up to 4800 MB/s read, latest standard'),
('UFS 4.0', 'UFS 4.0 - Up to 4200 MB/s read'),
('UFS 3.1', 'UFS 3.1 - Up to 2900 MB/s read'),
('UFS 3.0', 'UFS 3.0 - Up to 2100 MB/s read'),
('UFS 2.2', 'UFS 2.2 - Up to 1400 MB/s read'),
('UFS 2.1', 'UFS 2.1 - Up to 850 MB/s read'),
('UFS 2.0', 'UFS 2.0 - Up to 350 MB/s read'),

-- NVMe (used in high-end phones, iPads, tablets)
('NVMe', 'NVMe - PCIe-based storage (high-performance)'),
('NVMe PCIe 4.0', 'NVMe PCIe 4.0 - Ultra-fast storage'),
('NVMe PCIe 3.0', 'NVMe PCIe 3.0 - Fast storage'),

-- eMMC (older/budget phones)
('eMMC 5.1', 'eMMC 5.1 - Up to 250 MB/s (budget devices)'),
('eMMC 5.0', 'eMMC 5.0 - Up to 400 MB/s'),
('eMMC 4.5', 'eMMC 4.5 - Older standard'),

-- Generic
('Unknown', 'Storage type not specified')
ON CONFLICT (storage_type) DO NOTHING;

-- Step 6.2 MAIN VARIANT TABLE (REVISED WITH LOOKUPS)

CREATE TABLE mobile_specs.variant (
    variant_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL,
    
    -- RAM Specifications (FK to lookup)
    ram_capacity SMALLINT,
    ram_type_id INTEGER,
    ram_frequency DECIMAL(4,2),  -- in GHz
    virtual_ram_availability BOOLEAN DEFAULT FALSE,
    virtual_ram_size SMALLINT,  -- in GB
    
    -- Storage Specifications (FK to lookup)
    storage_capacity SMALLINT,  -- in GB
    storage_type_id INTEGER,
    expandable_storage BOOLEAN DEFAULT FALSE,
    
    -- Pricing (Indian Rupees)
    launch_price DECIMAL(10,2),  -- in ₹
    
    -- Variant Type
    is_base_variant BOOLEAN DEFAULT FALSE,
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_variant_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_variant_ram_type 
        FOREIGN KEY (ram_type_id) 
        REFERENCES mobile_specs.lookup_ram_types(ram_type_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_variant_storage_type 
        FOREIGN KEY (storage_type_id) 
        REFERENCES mobile_specs.lookup_storage_types(storage_type_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    -- Constraints
    CONSTRAINT chk_ram_capacity CHECK (ram_capacity > 0 AND ram_capacity <= 128),
    CONSTRAINT chk_ram_frequency CHECK (ram_frequency > 0 AND ram_frequency <= 10.0),
    CONSTRAINT chk_virtual_ram_logic CHECK ((virtual_ram_availability = FALSE AND virtual_ram_size IS NULL) OR (virtual_ram_availability = TRUE AND virtual_ram_size > 0 AND virtual_ram_size <= 32)),
    CONSTRAINT chk_storage_capacity CHECK (storage_capacity > 0 AND storage_capacity <= 8192),
    CONSTRAINT chk_launch_price CHECK (launch_price >= 0),
    CONSTRAINT uq_variant_identity UNIQUE (model_id, ram_capacity, ram_type_id, storage_capacity, storage_type_id)
);

CREATE UNIQUE INDEX idx_unique_base_variant_per_phone
ON mobile_specs.variant (model_id)
WHERE is_base_variant = TRUE;

-- Trigger
CREATE TRIGGER set_variant_timestamp
    BEFORE UPDATE ON mobile_specs.variant
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.variant
COMMENT ON TABLE mobile_specs.variant IS 
'ENTITY: Represents a specific hardware configuration (SKU) of a phone model (e.g., "8GB/256GB" vs "12GB/512GB").
 RELATIONSHIP: Many-to-One with mobile_specs.phones.
 GOVERNANCE: SAFE.
 - Admin AI can INSERT new variants as found (e.g., a new 1TB version released later).
 - Must link to a valid model_id.
 
 DATA MODEL:
 - Separation of Concerns: Physical RAM and Virtual RAM are stored separately. DO NOT SUM THEM.
 - Pricing: Stored per variant.
 
 SAFETY:
 - Deletion: Cascades on Phone deletion. Safe to delete individual variants if they are discontinued.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.variant.variant_id IS 
'DEFINITION: Primary Key. Unique identifier for this specific configuration.';

COMMENT ON COLUMN mobile_specs.variant.model_id IS 
'DEFINITION: Foreign Key linking to the parent phone.
 AI LOGIC: All variants sharing this ID belong to the same marketing model.';

-- RAM SEGMENT
COMMENT ON COLUMN mobile_specs.variant.ram_capacity IS 
'DEFINITION: Physical Random Access Memory size.
 UNIT: Gigabytes (GB).
 CONSTRAINTS: Range 1-128.
 AI LOGIC: Strictly Physical RAM. Do not include "Virtual RAM" or "RAM Boost" in this value.';

COMMENT ON COLUMN mobile_specs.variant.ram_type_id IS 
'DEFINITION: FK to RAM Technology standard (LPDDR5, etc.).
 AI LOGIC: Determines memory speed/efficiency class.';

COMMENT ON COLUMN mobile_specs.variant.ram_frequency IS 
'DEFINITION: Operating frequency of the RAM.
 UNIT: Gigahertz (GHz).
 AI LOGIC: Technical metric. Often NULL for budget phones.';

COMMENT ON COLUMN mobile_specs.variant.virtual_ram_availability IS 
'DEFINITION: Boolean flag for software-based memory extension (Dynamic RAM/RAM Plus).
 AI LOGIC: If TRUE, check virtual_ram_size. If FALSE, size must be NULL.';

COMMENT ON COLUMN mobile_specs.variant.virtual_ram_size IS 
'DEFINITION: Maximum capacity of expandable virtual memory.
 UNIT: Gigabytes (GB).
 AI LOGIC: Marketing feature only. Do not add to physical RAM for performance sorting.';

-- STORAGE SEGMENT
COMMENT ON COLUMN mobile_specs.variant.storage_capacity IS 
'DEFINITION: Internal Read-Only Memory (ROM) size.
 UNIT: Gigabytes (GB).
 EXAMPLE: 128, 256, 1024 (for 1TB).
 AI LOGIC: Primary metric for "Storage" filtering.';

COMMENT ON COLUMN mobile_specs.variant.storage_type_id IS 
'DEFINITION: FK to Storage Technology standard (UFS 4.0, eMMC).
 AI LOGIC: Critical for system responsiveness scoring (UFS >> eMMC).';

COMMENT ON COLUMN mobile_specs.variant.expandable_storage IS 
'DEFINITION: Boolean indicating presence of a microSD card slot (dedicated or hybrid).
 AI LOGIC: "True" value is highly valued by budget/mid-range users.';

-- PRICING & METADATA
COMMENT ON COLUMN mobile_specs.variant.launch_price IS 
'DEFINITION: Official launch price in India.
 UNIT: Indian Rupees (INR).
 CONSTRAINTS: Must be positive.
 AI LOGIC: The specific price for THIS RAM/Storage combo. Do not use the "starting at" price for higher-end variants.';

COMMENT ON COLUMN mobile_specs.variant.is_base_variant IS 
'DEFINITION: Flag indicating the entry-level configuration (lowest RAM/Storage).
 AI LOGIC: 
 - TRUE for exactly one variant per model.
 - Used as the "Anchor Price" when displaying the phone in lists (e.g., "iPhone 15 starts at ₹79,900").';
-- Indexes
CREATE INDEX idx_variant_ram_type ON mobile_specs.variant(ram_type_id);
CREATE INDEX idx_variant_storage_type ON mobile_specs.variant(storage_type_id);
CREATE INDEX idx_variant_price ON mobile_specs.variant(launch_price);

-- Composite Index for ram + storage queries (e.g., "show me all phones with 12 + 512GB variants.")
CREATE INDEX idx_variant_ram_storage ON mobile_specs.variant(ram_capacity, storage_capacity);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('variant', 'lookup_ram_types', 'lookup_storage_types')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;


-- Step 7: Display specs
-- Step 7.1: LOOKUP TABLES (ONE-TO-MANY)

-- Panel Types Lookup
CREATE TABLE mobile_specs.lookup_panel_types (
    panel_type_id SERIAL PRIMARY KEY,
    panel_type VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_panel_types_timestamp
BEFORE UPDATE ON mobile_specs.lookup_panel_types
FOR EACH ROW
EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_panel_types
COMMENT ON TABLE mobile_specs.lookup_panel_types IS 
'ENTITY: Registry of display technology standards (underlying panel hardware).
 EXAMPLES: "OLED", "IPS LCD", "LTPO AMOLED", "Super Retina XDR OLED".
 GOVERNANCE: RESTRICTED. 
 - Admin AI must distinguish between Branding (e.g., "Fluid AMOLED") and Technology (OLED).
 - Prefer specific technical names over generic ones (e.g., "LTPO OLED" is better than just "OLED").
 RELATIONSHIP: Referenced by mobile_specs.phone_displays (panel_type_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_panel_types.panel_type_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_panel_types.panel_type IS 
'DEFINITION: The technical marketing name of the display panel.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - Key factor for "Visual Quality" scoring (OLED > LCD). 
 - Keywords like "LTPO" imply variable refresh rate support.';

COMMENT ON COLUMN mobile_specs.lookup_panel_types.description IS 
'DEFINITION: Technical explanation (e.g., "Organic Light Emitting Diode with variable refresh").
 AI LOGIC: Contextual info only.';

INSERT INTO mobile_specs.lookup_panel_types (panel_type, description) VALUES
('AMOLED', 'Active Matrix Organic Light-Emitting Diode'),
('Super AMOLED', 'Samsung Super AMOLED'),
('Dynamic AMOLED', 'Samsung Dynamic AMOLED'),
('Dynamic AMOLED 2X', 'Samsung Dynamic AMOLED 2X'),
('LTPO OLED', 'Low-Temperature Polycrystalline Oxide OLED'),
('LTPO Super AMOLED', 'LTPO technology with Super AMOLED'),
('LTPO Dynamic AMOLED', 'LTPO with Dynamic AMOLED'),
('Super Retina XDR', 'Apple Super Retina XDR OLED'),
('LTPO Super Retina XDR', 'Apple LTPO Super Retina XDR'),
('Fluid AMOLED', 'OnePlus Fluid AMOLED'),
('LTPO Fluid AMOLED', 'OnePlus LTPO Fluid AMOLED'),
('P-OLED', 'Plastic OLED'),
('IPS LCD', 'In-Plane Switching LCD'),
('TFT LCD', 'Thin-Film Transistor LCD'),
('PLS LCD', 'Plane-to-Line Switching LCD'),
('Liquid Retina', 'Apple Liquid Retina LCD'),
('Liquid Retina XDR', 'Apple Liquid Retina XDR (mini-LED)'),
('MicroLED', 'Micro Light-Emitting Diode')
ON CONFLICT (panel_type) DO NOTHING;

-- Screen Shapes Lookup
CREATE TABLE mobile_specs.lookup_screen_shapes (
    shape_id SERIAL PRIMARY KEY,
    shape_name VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_screen_shapes_timestamp
BEFORE UPDATE ON mobile_specs.lookup_screen_shapes
FOR EACH ROW
EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_screen_shapes
COMMENT ON TABLE mobile_specs.lookup_screen_shapes IS 
'ENTITY: Registry of screen form factors and curvature.
 EXAMPLES: "Flat", "Curved Edge", "Waterfall", "Foldable (Inner)", "Cover Screen".
 GOVERNANCE: RESTRICTED. 
 - Admin AI must verify if the phone is actually curved or just has "2.5D glass" (which is effectively Flat).
 - Critical for distinguishing Foldable phones.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_screen_shapes.shape_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_screen_shapes.shape_name IS 
'DEFINITION: The physical geometry of the screen glass.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Curved" displays are often premium/flagship indicators.
 - "Foldable" shapes trigger specific UI handling (dual display logic).';

INSERT INTO mobile_specs.lookup_screen_shapes (shape_name, description) VALUES
('Flat', 'Flat display with no curves'),
('Curved', 'Curved edges on sides'),
('Edge Display', 'Samsung Edge display with curved sides'),
('2.5D Curved', '2.5D curved glass edges'),
('Waterfall Display', 'Extreme curved edges (waterfall effect)'),
('Foldable', 'Foldable display (inner screen)'),
('Rollable', 'Rollable/expandable display')
ON CONFLICT (shape_name) DO NOTHING;

-- Glass Protection Lookup
CREATE TABLE mobile_specs.lookup_glass_protection (
    protection_id SERIAL PRIMARY KEY,
    protection_name VARCHAR(100) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_glass_protection_timestamp
BEFORE UPDATE ON mobile_specs.lookup_glass_protection
FOR EACH ROW
EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_glass_protection
COMMENT ON TABLE mobile_specs.lookup_glass_protection IS 
'ENTITY: Registry of screen durability/protection layers.
 EXAMPLES: "Corning Gorilla Glass Victus 2", "Ceramic Shield", "Panda Glass", "Schott Xensation".
 GOVERNANCE: SAFE. 
 - Admin AI can insert new glass versions (e.g., "Victus 3") as they launch.
 - Must normalize branding: "Gorilla Glass 5" is preferred over "Corning GG 5".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_glass_protection.protection_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_glass_protection.protection_name IS 
'DEFINITION: Official commercial name of the protection glass.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - Primary metric for "Durability" scoring.
 - Newer versions (Victus > GG6 > GG5) imply better drop resistance.';

INSERT INTO mobile_specs.lookup_glass_protection (protection_name, description) VALUES
-- Corning Gorilla Glass
('Gorilla Glass Victus 2', 'Corning Gorilla Glass Victus 2'),
('Gorilla Glass Victus', 'Corning Gorilla Glass Victus'),
('Gorilla Glass 7', 'Corning Gorilla Glass 7'),
('Gorilla Glass 6', 'Corning Gorilla Glass 6'),
('Gorilla Glass 5', 'Corning Gorilla Glass 5'),
('Gorilla Glass 3', 'Corning Gorilla Glass 3'),
('Gorilla Glass Armor', 'Samsung Gorilla Glass Armor (anti-reflective)'),

-- Apple
('Ceramic Shield', 'Apple Ceramic Shield glass'),
('Ceramic Shield 2', 'Apple Ceramic Shield glass version 2'),

-- Chinese Brands
('Kunlun Glass', 'Huawei Kunlun Glass'),
('Dragon Crystal Glass', 'Xiaomi Dragon Crystal Glass'),
('Panda Glass', 'Chinese Panda Glass'),

-- Generic
('Tempered Glass', 'Generic tempered glass protection'),
('No Protection', 'No specific glass protection mentioned')
ON CONFLICT (protection_name) DO NOTHING;

-- Step 7.2 LOOKUP TABLE (MANY-TO-MANY)

-- Display Features Lookup
CREATE TABLE mobile_specs.lookup_display_features (
    feature_id SERIAL PRIMARY KEY,
    feature_name VARCHAR(100) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_display_features_timestamp
BEFORE UPDATE ON mobile_specs.lookup_display_features
FOR EACH ROW
EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_display_features
COMMENT ON TABLE mobile_specs.lookup_display_features IS 
'ENTITY: Registry of specific display capabilities, certifications, and software features.
 EXAMPLES: "HDR10+", "Dolby Vision", "Always-on Display", "Wet Touch", "DC Dimming".
 GOVERNANCE: RESTRICTED. 
 - Admin AI must normalize marketing terms (e.g., map "AOD" -> "Always-on Display").
 - EXCLUSION RULE: Do not insert numeric specifications here (e.g., do not add "120Hz" or "3000nits" here; use dedicated columns in "phone_displays").
 RELATIONSHIP: Many-to-Many via "phone_display_features" junction table.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_display_features.feature_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_display_features.feature_name IS 
'DEFINITION: The canonical marketing name of the feature.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - Use the full, formal name (e.g., "Dolby Vision", not "Dolby").
 - Check the "lookup_feature_aliases" table before inserting to prevent duplicates.';

COMMENT ON COLUMN mobile_specs.lookup_display_features.description IS 
'DEFINITION: Brief explanation of what the feature does (e.g., "High dynamic range video format").
 AI LOGIC: Contextual info for user Q&A.';

INSERT INTO mobile_specs.lookup_display_features (feature_name, description) VALUES
-- HDR Standards
('HDR10', 'HDR10 support'),
('HDR10+', 'HDR10+ with dynamic metadata'),
('Dolby Vision', 'Dolby Vision HDR'),
('HLG', 'Hybrid Log-Gamma HDR'),

-- Color Standards
('DCI-P3', 'DCI-P3 wide color gamut'),
('sRGB', 'sRGB color gamut'),
('10-bit Color', '10-bit color depth (1 billion colors)'),
('True Tone', 'Apple True Tone color adjustment'),

-- Refresh Rate Features
('ProMotion', 'Apple ProMotion adaptive refresh'),
('Adaptive Refresh Rate', 'Dynamic refresh rate adjustment'),
('LTPO', 'Low-Temperature Polycrystalline Oxide for variable refresh'),

-- Display Modes
('Always-on Display', 'Always-on display (AOD)'),
('Ambient Display', 'Ambient display mode'),
('Edge Lighting', 'Samsung Edge lighting notifications'),

-- Eye Comfort
('DC Dimming', 'DC Dimming (flicker-free)'),
('Eye Comfort Mode', 'Blue light filter / Eye comfort'),
('Reading Mode', 'E-book reading mode'),
('Night Mode', 'Night/Dark mode optimization'),
('Low Blue Light', 'Low blue light emission'),

-- Touch Features
('240Hz Touch Sampling', '240Hz touch sampling rate'),
('360Hz Touch Sampling', '360Hz touch sampling rate'),
('480Hz Touch Sampling', '480Hz touch sampling rate'),
('3D Touch', 'Pressure-sensitive touch'),
('Haptic Touch', 'Apple Haptic Touch'),

-- Protection Features
('Anti-glare Coating', 'Anti-glare/anti-reflective coating'),
('Scratch Resistant', 'Scratch resistant coating'),
('Oleophobic Coating', 'Fingerprint resistant coating'),

-- Display Technologies
('Vision Booster', 'Samsung Vision Booster (outdoor visibility)'),
('Sunlight Display', 'Enhanced outdoor/sunlight visibility'),
('Color Accuracy', 'Factory calibrated color accuracy'),
('Delta E < 1', 'Professional color accuracy (Delta E < 1)')
ON CONFLICT (feature_name) DO NOTHING;

-- Step 7.3 MAIN PHONE DISPLAYS TABLE (REVISED)

CREATE TABLE mobile_specs.phone_displays (
    display_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL,
    
    -- Display Classification
    display_type VARCHAR(20) NOT NULL,  -- 'Main', 'Cover', 'Inner', 'Outer', 'Secondary'
    display_position VARCHAR(20) DEFAULT 'Primary' NOT NULL,   -- 'Primary', 'Secondary', 'Tertiary' (for tri-folds)
    
    -- Panel Specifications (FK to lookup)
    panel_type_id INTEGER,
    size_inch DECIMAL(4,2),
    
    -- Resolution
    resolution_height_px SMALLINT,
    resolution_width_px SMALLINT,
    aspect_ratio VARCHAR(20),
    ppi SMALLINT,
    
    -- Display Quality
    colour_depth SMALLINT,
    refresh_rate SMALLINT,
    brightness_hbm SMALLINT,
    brightness_peak SMALLINT,
    pwm_frequency INTEGER,
    
    -- Physical Characteristics (FKs to lookups)
    screen_to_body_ratio DECIMAL(4,2),
    shape_id INTEGER,
    protection_id INTEGER,
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_phone_displays_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_displays_panel_type 
        FOREIGN KEY (panel_type_id) 
        REFERENCES mobile_specs.lookup_panel_types(panel_type_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_displays_shape 
        FOREIGN KEY (shape_id) 
        REFERENCES mobile_specs.lookup_screen_shapes(shape_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_displays_protection 
        FOREIGN KEY (protection_id) 
        REFERENCES mobile_specs.lookup_glass_protection(protection_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    -- Constraints
    CONSTRAINT chk_display_type CHECK (display_type IN ('Main', 'Cover', 'Inner', 'Outer', 'Secondary')),
    CONSTRAINT chk_display_position CHECK (display_position IN ('Primary', 'Secondary', 'Tertiary', 'Quaternary') OR display_position IS NULL),
    CONSTRAINT chk_size_inch CHECK (size_inch > 0 AND size_inch <= 20.0),
    CONSTRAINT chk_resolution_height CHECK (resolution_height_px > 0 AND resolution_height_px <= 10000),
    CONSTRAINT chk_resolution_width CHECK (resolution_width_px > 0 AND resolution_width_px <= 10000),
    CONSTRAINT chk_ppi CHECK (ppi > 0 AND ppi <= 1000),
    CONSTRAINT chk_colour_depth CHECK (colour_depth > 0 AND colour_depth <= 16),
    CONSTRAINT chk_refresh_rate CHECK (refresh_rate > 0 AND refresh_rate <= 500),
    CONSTRAINT chk_brightness_hbm CHECK (brightness_hbm > 0 AND brightness_hbm <= 5000),
    CONSTRAINT chk_brightness_peak CHECK (brightness_peak > 0 AND brightness_peak <= 5000),
    CONSTRAINT chk_pwm_frequency CHECK (pwm_frequency > 0),
    CONSTRAINT chk_screen_ratio CHECK (screen_to_body_ratio > 0 AND screen_to_body_ratio <= 100),
    CONSTRAINT uq_phone_display_identity UNIQUE (model_id, display_type, display_position);
);

-- Trigger
CREATE TRIGGER set_phone_displays_timestamp
    BEFORE UPDATE ON mobile_specs.phone_displays
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_displays
COMMENT ON TABLE mobile_specs.phone_displays IS 
'ENTITY: Detailed specifications for every screen on the device.
 RELATIONSHIP: Many-to-One with mobile_specs.phones.
 - Standard Phones: 1 row (display_type = "Main").
 - Foldables: 2+ rows ("Main" = Inner, "Cover" = Outer).
 GOVERNANCE: RESTRICTED.
 - Admin AI must identify the correct "display_type" before inserting.
 - DO NOT average specs across multiple screens.
 SAFETY:
 - Deletion: Cascades on Phone deletion.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_displays.display_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.phone_displays.display_type IS 
'DEFINITION: The functional role of the screen.
 VALUES: "Main" (Primary), "Cover" (Foldable Outer), "Secondary" (Rear mini-displays).
 AI LOGIC: 
 - For "Screen Size" rankings, ALWAYS filter by display_type = "Main".
 - Do not sum the sizes of Main + Cover screens.';

COMMENT ON COLUMN mobile_specs.phone_displays.panel_type_id IS 
'DEFINITION: FK to Panel Technology (OLED, LCD, LTPO).
 AI LOGIC: Determines "Always-on Display" capability and battery efficiency.';

COMMENT ON COLUMN mobile_specs.phone_displays.size_inch IS 
'DEFINITION: Diagonal screen size.
 UNIT: Inches.
 AI LOGIC: Standard metric for "Phablet" or "Compact" classification.';

COMMENT ON COLUMN mobile_specs.phone_displays.resolution_height_px IS 
'DEFINITION: Vertical pixel count (in standard portrait orientation).
 UNIT: Pixels.
 AI LOGIC: Used with Width to calculate total pixel density.';

COMMENT ON COLUMN mobile_specs.phone_displays.ppi IS 
'DEFINITION: Pixel Density (Pixels Per Inch).
 UNIT: PPI.
 AI LOGIC: Key metric for "Sharpness". If missing, calculate as sqrt(h^2 + w^2) / size.';

COMMENT ON COLUMN mobile_specs.phone_displays.refresh_rate IS 
'DEFINITION: Maximum native refresh rate.
 UNIT: Hertz (Hz).
 CONSTRAINTS: Max 500.
 AI LOGIC: Critical for "Gaming" scores. 120Hz is the current standard for premium devices.';

COMMENT ON COLUMN mobile_specs.phone_displays.brightness_hbm IS 
'DEFINITION: High Brightness Mode (Global sustained brightness in sunlight).
 UNIT: Nits.
 AI LOGIC: The specific metric for "Outdoor Visibility". Compare this value for "Brightest Display" queries, NOT the Peak brightness.';

COMMENT ON COLUMN mobile_specs.phone_displays.brightness_peak IS 
'DEFINITION: Peak Brightness (Small window, HDR content only).
 UNIT: Nits.
 AI LOGIC: Marketing number. Higher than HBM. Do not mix HBM and Peak values in comparisons.';

COMMENT ON COLUMN mobile_specs.phone_displays.pwm_frequency IS 
'DEFINITION: Pulse Width Modulation dimming rate.
 UNIT: Hertz (Hz).
 AI LOGIC: Key metric for "Eye Comfort" queries. Higher is better (e.g., 2160Hz > 480Hz).';

COMMENT ON COLUMN mobile_specs.phone_displays.screen_to_body_ratio IS 
'DEFINITION: Percentage of the front face covered by the display.
 UNIT: Percentage (0-100).
 AI LOGIC: Metric for "Bezel" size. Higher = Thinner bezels.';

COMMENT ON COLUMN mobile_specs.phone_displays.protection_id IS 
'DEFINITION: FK to Glass Protection (Gorilla Glass, etc.).
 AI LOGIC: Determines "Scratch/Drop Resistance" score.';

-- Indexes
CREATE INDEX idx_phone_displays_panel_type ON mobile_specs.phone_displays(panel_type_id);
CREATE INDEX idx_phone_displays_refresh_rate ON mobile_specs.phone_displays(refresh_rate);
CREATE INDEX idx_phone_displays_size ON mobile_specs.phone_displays(size_inch);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('phone_displays', 'lookup_panel_types', 'lookup_screen_shapes', 
                     'lookup_glass_protection', 'lookup_display_features', 'phone_display_features')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;

-- Step 7.4 JUNCTION TABLE (MANY-TO-MANY)

CREATE TABLE mobile_specs.phone_display_features (
    display_id INTEGER NOT NULL,
    feature_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (display_id, feature_id),
    
    CONSTRAINT fk_display_feature_display 
        FOREIGN KEY (display_id) 
        REFERENCES mobile_specs.phone_displays(display_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_display_feature_feature 
        FOREIGN KEY (feature_id) 
        REFERENCES mobile_specs.lookup_display_features(feature_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_display_features_timestamp
    BEFORE UPDATE ON mobile_specs.phone_display_features
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_display_features
COMMENT ON TABLE mobile_specs.phone_display_features IS 
'ENTITY: Junction table linking specific screens to their supported features.
 RELATIONSHIP: Many-to-Many (One Display <-> Many Features).
 GOVERNANCE: SAFE.
 - Admin AI can freely link existing features to displays.
 - CONTEXT AWARENESS: Ensure features are mapped to the correct "display_id". 
   (e.g., Don''t tag the "Cover Screen" with features that only belong to the "Main Screen").';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_display_features.display_id IS 
'DEFINITION: Foreign Key to the specific screen (Main/Cover/etc).
 AI LOGIC: Parent container for the features.';

COMMENT ON COLUMN mobile_specs.phone_display_features.feature_id IS 
'DEFINITION: Foreign Key to the feature definition (HDR, Dolby Vision, etc).
 AI LOGIC: The specific capability being claimed.';

CREATE INDEX idx_display_features_display ON mobile_specs.phone_display_features(display_id);
CREATE INDEX idx_display_features_feature ON mobile_specs.phone_display_features(feature_id);

-- Step 8: Body features table
CREATE TABLE mobile_specs.body_features (
    body_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL UNIQUE,
    
    -- Dimensions
    length DECIMAL(5,2),  -- in mm (e.g., 159.90)
    breadth DECIMAL(5,2),  -- in mm (e.g., 76.70)
    height DECIMAL(5,2),   -- in mm (e.g., 8.25)
    length_folded DECIMAL(5,2),
    breadth _folded DECIMAL(5,2),
    height _folded DECIMAL(5,2),
    weight DECIMAL(6,2),   -- in grams (e.g., 221.00)
    
    -- Build & Design
    build TEXT,  -- "Glass front (Gorilla Glass Victus 2), aluminum frame, glass back"
    buttons TEXT,  -- "Power button (Right), Volume rocker (Right), Action button (Left)"
    colors TEXT CHECK (length(trim(colors)) > 0),  -- "Black Titanium, White Titanium, Blue Titanium, Natural Titanium"
    
    -- Stylus Support
    has_stylus BOOLEAN DEFAULT FALSE,
    stylus_features TEXT,  -- "S Pen included, 4096 pressure levels, Air Actions"
    
    -- Additional Features
    other_features TEXT,  -- "Foldable hinge, MagSafe compatible, Ceramic Shield"
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Key
    CONSTRAINT fk_body_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    -- Constraints
    CONSTRAINT chk_length CHECK (length > 0 AND length <= 500),
    CONSTRAINT chk_breadth CHECK (breadth > 0 AND breadth <= 500),
    CONSTRAINT chk_height CHECK (height > 0 AND height <= 100),
    CONSTRAINT chk_weight CHECK (weight > 0 AND weight <= 1000),
    CONSTRAINT chk_stylus_logic CHECK ((has_stylus = FALSE AND stylus_features IS NULL) OR (has_stylus = TRUE AND stylus_features IS NOT NULL))
);

-- Trigger
CREATE TRIGGER set_body_features_timestamp
    BEFORE UPDATE ON mobile_specs.body_features
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.body_features
COMMENT ON TABLE mobile_specs.body_features IS 
'ENTITY: Physical dimensions, build materials, and design attributes.
 RELATIONSHIP: One-to-One with mobile_specs.phones.
 GOVERNANCE: RESTRICTED.
 - Admin AI must parse unstructured text into specific columns.
 - FOLDABLE RULE: Store **Unfolded/Open** dimensions in numeric columns. Store "Folded" dimensions in "other_features".
 SAFETY: Deletion Cascades on Phone deletion.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.body_features.body_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.body_features.model_id IS 
'DEFINITION: Foreign Key linking to the parent phone.
 CONSTRAINTS: Unique (1:1 Relationship).';

-- DIMENSIONS
COMMENT ON COLUMN mobile_specs.body_features.length IS 
'DEFINITION: Vertical length (Height) in mm.
 AI LOGIC: For Foldables, use the Unfolded length.';

COMMENT ON COLUMN mobile_specs.body_features.breadth IS 
'DEFINITION: Horizontal width in mm.
 AI LOGIC: Critical for "One-handed use" filtering (< 72mm is compact).';

COMMENT ON COLUMN mobile_specs.body_features.height IS 
'DEFINITION: Thickness/Depth in mm.
 AI LOGIC: Measure at thinnest point. For Foldables, use Unfolded state.';

COMMENT ON COLUMN mobile_specs.body_features.weight IS 
'DEFINITION: Total device weight in Grams (g).
 AI LOGIC: Key metric for "Lightweight" queries.';

-- BUILD & DESIGN
COMMENT ON COLUMN mobile_specs.body_features.build IS 
'DEFINITION: General chassis material (e.g., "Titanium frame", "Aluminum chassis").
 AI LOGIC: Describes the *frame* or structural build. Do not list back-cover materials here if they vary by color.';

COMMENT ON COLUMN mobile_specs.body_features.buttons IS 
'DEFINITION: Layout of physical buttons (e.g., "Action Button", "Camera Control").';

COMMENT ON COLUMN mobile_specs.body_features.colors IS 
'DEFINITION: Comma-separated list of colors and their specific finishes.
 FORMAT: "Color Name (Finish Material)"
 EXAMPLE: "Scarab (Alcantara), Mountain Trail (Wood), Rio Red (Vegan Leather), Black (Glass)".
 AI LOGIC: 
 - Critical for differentiating "Vegan Leather" options from standard "Glass" options.
 - Map user queries for "Leather phones" to the text inside the parentheses.';

-- STYLUS & EXTRAS
COMMENT ON COLUMN mobile_specs.body_features.has_stylus IS 
'DEFINITION: Boolean flag for *integrated* stylus support (e.g., S-Pen).';

COMMENT ON COLUMN mobile_specs.body_features.stylus_features IS 
'DEFINITION: Details on pen capabilities (Latency, Air Actions).';

COMMENT ON COLUMN mobile_specs.body_features.other_features IS 
'DEFINITION: Catch-all for physical traits (e.g., "Foldable Hinge mechanism", "MagSafe").
 EXCLUSION: Do NOT store IP Ratings or MIL-STD certifications here (Use the dedicated "certifications" table).';

-- Indexes
CREATE INDEX idx_body_weight ON mobile_specs.body_features(weight);
CREATE INDEX idx_body_has_stylus ON mobile_specs.body_features(has_stylus);

-- Verify
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_name = 'body_features' AND table_schema = 'mobile_specs'
ORDER BY ordinal_position;


-- Step 9: Charging specs
-- Step 9.1: Lookup table for charging specs
-- 1. Cable Types Lookup (Universal)
CREATE TABLE mobile_specs.lookup_cable_types (
    cable_type_id SERIAL PRIMARY KEY,
    cable_type VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_cable_types_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_cable_types
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_cable_types
COMMENT ON TABLE mobile_specs.lookup_cable_types IS 
'ENTITY: Registry of data/charging cable standards included in the box.
 EXAMPLES: "USB Type-C to Type-C", "USB Type-A to Type-C", "Lightning to Type-C".
 GOVERNANCE: SAFE.
 - Admin AI can insert new connector combinations.
 - Must specify BOTH ends of the cable (e.g., not just "USB Cable", but "Type-C to Type-C").
 RELATIONSHIP: Referenced by mobile_specs.battery (cable_type_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_cable_types.cable_type_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_cable_types.cable_type IS 
'DEFINITION: The physical connector configuration.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Type-C to Type-C" implies modern PD charging support.
 - "Type-A to Type-C" usually indicates slower charging or legacy charger compatibility.';

COMMENT ON COLUMN mobile_specs.lookup_cable_types.description IS 
'DEFINITION: Details on data transfer speed or current rating (e.g., "Supports 6A current").';

INSERT INTO mobile_specs.lookup_cable_types (cable_type, description) VALUES
('Type-A to Type-C', 'USB Type-A to USB Type-C cable'),
('Type-C to Type-C', 'USB Type-C to USB Type-C cable'),
('Type-A to Lightning', 'USB Type-A to Apple Lightning cable'),
('Type-C to Lightning', 'USB Type-C to Apple Lightning cable')
ON CONFLICT (cable_type) DO NOTHING;

-- 2. Battery Types Lookup
CREATE TABLE mobile_specs.lookup_battery_types (
    battery_type_id SERIAL PRIMARY KEY,
    battery_type VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);
-- Trigger
CREATE TRIGGER set_lookup_battery_types_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_battery_types
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_battery_types
COMMENT ON TABLE mobile_specs.lookup_battery_types IS 
'ENTITY: Registry of battery chemical compositions.
 EXAMPLES: "Li-Po" (Lithium Polymer), "Li-Ion" (Lithium Ion), "Silicon-Carbon" (Si-C).
 GOVERNANCE: RESTRICTED.
 - Admin AI must distinguish between standard "Li-Po" and high-density "Silicon-Carbon" (Si/C).
 - Do NOT put capacity (mAh) here.
 RELATIONSHIP: Referenced by mobile_specs.battery (battery_type_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_battery_types.battery_type_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_battery_types.battery_type IS 
'DEFINITION: The chemical technology of the battery cell.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Silicon-Carbon": The new premium standard. Allows higher capacity in thinner bodies (e.g., 6000mAh in 8mm).
 - "Li-Po": The standard for most modern phones.';

COMMENT ON COLUMN mobile_specs.lookup_battery_types.description IS 
'DEFINITION: Technical pros/cons (e.g., "High energy density, longer cycle life").';

INSERT INTO mobile_specs.lookup_battery_types (battery_type, description) VALUES
('Li-Po', 'Lithium Polymer'),
('Li-Ion', 'Lithium Ion'),
('Graphene', 'Graphene battery'),
('Silicon-Carbon', 'Silicon-Carbon battery')
ON CONFLICT (battery_type) DO NOTHING;

-- 3. Charger Technologies Lookup (Universal Standards)
CREATE TABLE mobile_specs.lookup_charger_technologies (
    technology_id SERIAL PRIMARY KEY,
    technology_name VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_charger_technologies_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_charger_technologies
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();


-- TABLE: mobile_specs.lookup_charger_technologies
COMMENT ON TABLE mobile_specs.lookup_charger_technologies IS 
'ENTITY: Registry of fast-charging protocols and standards.
 EXAMPLES: "Power Delivery 3.0", "PPS", "SuperVOOC", "HyperCharge", "Quick Charge 5".
 GOVERNANCE: RESTRICTED.
 - Admin AI must distinguish between Universal (PD/PPS) and Proprietary (VOOC/HyperCharge) standards.
 - A phone often supports multiple standards (handled via junction table).
 RELATIONSHIP: Many-to-Many via "phone_charging_standards" (if exists) or referenced in battery table.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_charger_technologies.technology_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_charger_technologies.technology_name IS 
'DEFINITION: The official marketing name of the charging protocol.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "PPS" / "PD 3.0": Indicates compatibility with 3rd-party laptop chargers.
 - "SuperVOOC" / "HyperCharge": Requires the specific proprietary brick for max speed.';

COMMENT ON COLUMN mobile_specs.lookup_charger_technologies.description IS 
'DEFINITION: Technical details (Voltage/Amperage steps).';

INSERT INTO mobile_specs.lookup_charger_technologies (technology_name, description) VALUES
('GaN', 'Gallium Nitride technology'),
('PD 3.0', 'USB Power Delivery 3.0'),
('PD 3.1', 'USB Power Delivery 3.1'),
('PD 3.2', 'USB Power Delivery 3.2'),
('Quick Charge 3.0', 'Qualcomm Quick Charge 3.0'),
('Quick Charge 4.0', 'Qualcomm Quick Charge 4.0'),
('Quick Charge 5.0', 'Qualcomm Quick Charge 5.0'),
('PPS', 'Programmable Power Supply')
ON CONFLICT (technology_name) DO NOTHING;

-- 4. wireless charging lookup 
CREATE TABLE mobile_specs.lookup_wireless_charging_standards (
    wireless_standard_id SERIAL PRIMARY KEY,
    standard_name VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_wireless_charging_standards_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_wireless_charging_standards
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_wireless_charging_standards
COMMENT ON TABLE mobile_specs.lookup_wireless_charging_standards IS 
'ENTITY: Registry of open industry standards for wireless power transfer.
 EXAMPLES: "Qi", "Qi2", "PMA".
 GOVERNANCE: RESTRICTED.
 - Admin AI must distinguish between the *Base Standard* (Qi) and *Proprietary Boosts* (which go in the proprietary table).
 - "MagSafe" is PROPRIETARY (Apple), but it is *compatible* with Qi.
 RELATIONSHIP: Many-to-Many via junction tables.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_wireless_charging_standards.wireless_standard_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_wireless_charging_standards.standard_name IS 
'DEFINITION: The official technical standard name.
 EXAMPLE: "Qi 1.3", "Qi2 (MPP)".
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Qi2": Implies magnetic alignment (like MagSafe) and 15W standard speed for Android/Apple.
 - "Qi": Generally capped at 5W-7.5W unless proprietary handshake exists.';

COMMENT ON COLUMN mobile_specs.lookup_wireless_charging_standards.description IS 
'DEFINITION: Technical details (Frequency, Max Wattage cap).';

INSERT INTO mobile_specs.lookup_wireless_charging_standards (standard_name, description) VALUES
('Qi', 'Qi wireless charging standard'),
('Qi2', 'Qi2 wireless charging standard (magnetic alignment, higher efficiency)'),
('MagSafe', 'Apple MagSafe wireless charging (magnetic, 15W–25W)')
ON CONFLICT (standard_name) DO NOTHING;

-- 5. Proprietary Charging Technologies Lookup (Brand-Specific)
CREATE TABLE mobile_specs.lookup_proprietary_charging (
    proprietary_id SERIAL PRIMARY KEY,
    technology_name VARCHAR(100) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_proprietary_charging_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_proprietary_charging
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_proprietary_charging
COMMENT ON TABLE mobile_specs.lookup_proprietary_charging IS 
'ENTITY: Registry of Brand-Specific WIRED charging accelerators.
 EXAMPLES: "SuperVOOC" (Oppo), "HyperCharge" (Xiaomi), "Warp Charge", "FlashCharge".
 GOVERNANCE: RESTRICTED.
 - SCOPE: WIRED TECHNOLOGY ONLY. Do not insert wireless tech (like MagSafe) here.
 - Admin AI can add new marketing names as brands invent them.
 - CRITICAL DISTINCTION: These technologies ONLY work with the specific branded charger/cable combo.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_proprietary_charging.proprietary_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_proprietary_charging.technology_name IS 
'DEFINITION: The marketing name of the wired fast-charging tech.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "SuperVOOC": Oppo/OnePlus proprietary wired tech.
 - Used to explain why a generic PD charger is slower than the official brick.';

COMMENT ON COLUMN mobile_specs.lookup_proprietary_charging.description IS 
'DEFINITION: Explanation of requirements (e.g., "Requires 10A cable").';

INSERT INTO mobile_specs.lookup_proprietary_charging (technology_name, description) VALUES
-- OPPO
('VOOC', 'OPPO VOOC fast charging'),
('SuperVOOC', 'OPPO SuperVOOC fast charging (65W-100W)'),
('SuperVOOC 2.0', 'OPPO SuperVOOC 2.0 (120W+)'),

-- OnePlus (uses OPPO tech since sister brand)
('Warp Charge', 'OnePlus Warp Charge'),
('Dash Charge', 'OnePlus Dash Charge (older generation)'),

-- Realme
('SuperDart', 'Realme SuperDart fast charging'),
('Dart Charge', 'Realme Dart Charge'),

-- Vivo/IQOO (same parent company)
('FlashCharge', 'Vivo/IQOO FlashCharge'),
('Super FlashCharge', 'Vivo/IQOO Super FlashCharge (120W+)'),

-- Xiaomi/Poco (Poco is Xiaomi sub-brand)
('HyperCharge', 'Xiaomi/Poco HyperCharge (67W-300W)'),
('Mi Turbo Charge', 'Xiaomi Mi Turbo Charge (older branding)'),

-- Motorola
('TurboPower', 'Motorola TurboPower fast charging'),

-- Samsung
('Super Fast Charging', 'Samsung Super Fast Charging'),
('Super Fast Charging 2.0', 'Samsung Super Fast Charging 2.0 (45W)'),
('Adaptive Fast Charging', 'Samsung Adaptive Fast Charging (AFC)'),

-- Infinix
('All-Round FastCharge', 'Infinix All-Round FastCharge'),
('All-Round FastCharge 2.0', 'Infinix All-Round FastCharge 2.0'),
('All-Round FastCharge 3.0', 'Infinix All-Round FastCharge 3.0'),

-- Huawei
('Huawei SuperCharge', 'Huawei SuperCharge'),
('Huawei SuperCharge 2.0', 'Huawei SuperCharge 2.0'),

-- OnePlus Nord
('SUPERVOOC', 'OnePlus SUPERVOOC (shared with OPPO)'),

-- Honor
('Honor SuperCharge', 'Honor SuperCharge')
ON CONFLICT (technology_name) DO NOTHING;

-- Verify
SELECT * FROM mobile_specs.lookup_proprietary_charging ORDER BY technology_name;

-- Step 9.2: create the main table
CREATE TABLE mobile_specs.charging_specs (
    charging_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL UNIQUE,
    
    -- Battery
    battery_capacity SMALLINT,  -- in mAh
    battery_type_id INTEGER,
    
    -- Wired Charging
    charging_voltage DECIMAL(4,2),  -- in Volts
    charging_ampere DECIMAL(4,2),   -- in Amps
    charging_power SMALLINT,  -- in Watts
    cable_type_id INTEGER,
    proprietary_charging_id INTEGER,  -- Brand-specific tech (VOOC, HyperCharge)
    charger_in_box BOOLEAN NOT NULL DEFAULT TRUE,
    
    -- Wireless Charging
    wireless_charging BOOLEAN DEFAULT FALSE,
    wireless_charging_power SMALLINT,  -- in Watts
    wireless_charging_standard_id INTEGER,
    
    -- Reverse Wireless Charging
    reverse_wireless_charging BOOLEAN DEFAULT FALSE,
    reverse_wireless_charging_power SMALLINT,  -- in Watts
    
    -- Additional Features
    battery_and_charging_features TEXT,
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_charging_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_charging_battery_type 
        FOREIGN KEY (battery_type_id) 
        REFERENCES mobile_specs.lookup_battery_types(battery_type_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_charging_cable_type 
        FOREIGN KEY (cable_type_id) 
        REFERENCES mobile_specs.lookup_cable_types(cable_type_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
        
    CONSTRAINT fk_charging_proprietary 
        FOREIGN KEY (proprietary_charging_id) 
        REFERENCES mobile_specs.lookup_proprietary_charging(proprietary_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,

    CONSTRAINT fk_charging_wireless_standard
        FOREIGN KEY (wireless_charging_standard_id)
        REFERENCES mobile_specs.lookup_wireless_charging_standards(wireless_standard_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    -- Constraints
    CONSTRAINT chk_battery_capacity CHECK (battery_capacity > 0 AND battery_capacity <= 30000),
    CONSTRAINT chk_charging_voltage CHECK (charging_voltage > 0 AND charging_voltage <= 50),
    CONSTRAINT chk_charging_ampere CHECK (charging_ampere > 0 AND charging_ampere <= 50),
    CONSTRAINT chk_charging_power CHECK (charging_power > 0 AND charging_power <= 300),
    CONSTRAINT chk_wireless_charging_logic CHECK ((wireless_charging = FALSE AND wireless_charging_power IS NULL) OR (wireless_charging = TRUE AND wireless_charging_power > 0 AND wireless_charging_power <= 100)),
    CONSTRAINT chk_wireless_standards_logic CHECK ((wireless_charging = FALSE AND wireless_charging_standard_id IS NULL) OR (wireless_charging = TRUE AND wireless_charging_standard_id IS NOT NULL)),
    CONSTRAINT chk_reverse_requires_wireless CHECK (reverse_wireless_charging = FALSE OR wireless_charging = TRUE),
    CONSTRAINT chk_reverse_wireless_charging_logic CHECK ((reverse_wireless_charging = FALSE AND reverse_wireless_charging_power IS NULL) OR (reverse_wireless_charging = TRUE AND reverse_wireless_charging_power > 0 AND reverse_wireless_charging_power <= 30))
);

-- Trigger
CREATE TRIGGER set_charging_specs_timestamp
    BEFORE UPDATE ON mobile_specs.charging_specs
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.charging_specs
COMMENT ON TABLE mobile_specs.charging_specs IS 
'ENTITY: The comprehensive power subsystem (Battery, Wired Charging, Wireless Charging).
 RELATIONSHIP: One-to-One with mobile_specs.phones.
 GOVERNANCE: RESTRICTED.
 - Admin AI must separate "Wired" watts from "Wireless" watts.
 - CRITICAL: "charger_in_box" is a high-priority field. If specific regional data is missing, assume FALSE for flagships (Apple/Samsung) and TRUE for Chinese brands, but Flag validation is required.
 SAFETY: Deletion Cascades on Phone deletion.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.charging_specs.charging_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.charging_specs.model_id IS 
'DEFINITION: Foreign Key linking to the parent phone.
 CONSTRAINTS: Unique (1:1 Relationship).';

-- BATTERY
COMMENT ON COLUMN mobile_specs.charging_specs.battery_capacity IS 
'DEFINITION: Total typical battery capacity.
 UNIT: Milliampere-hour (mAh).
 AI LOGIC: Primary metric for "Battery Life" estimation (along with Chipset efficiency).';

COMMENT ON COLUMN mobile_specs.charging_specs.battery_type_id IS 
'DEFINITION: FK to Battery Chemistry (Si-C vs Li-Po).
 AI LOGIC: "Silicon-Carbon" implies higher density (more mAh in smaller space).';

-- WIRED CHARGING
COMMENT ON COLUMN mobile_specs.charging_specs.charging_voltage IS 
'DEFINITION: Input voltage supported.
 UNIT: Volts (V).
 AI LOGIC: Technical detail. Use "charging_power" for general speed comparisons.';

COMMENT ON COLUMN mobile_specs.charging_specs.charging_ampere IS 
'DEFINITION: Input current supported.
 UNIT: Amperes (A).';

COMMENT ON COLUMN mobile_specs.charging_specs.charging_power IS 
'DEFINITION: Maximum advertised wired charging speed.
 UNIT: Watts (W).
 AI LOGIC: 
 - The "Headline Number" for speed (e.g., "120W"). 
 - If proprietary_charging_id is present, this speed is ONLY achievable with the official brick.';

COMMENT ON COLUMN mobile_specs.charging_specs.cable_type_id IS 
'DEFINITION: FK to the cable provided in the box.
 AI LOGIC: "Type-C to Type-C" is preferred for modern PD charging.';

COMMENT ON COLUMN mobile_specs.charging_specs.proprietary_charging_id IS 
'DEFINITION: FK to Wired Proprietary Protocol (SuperVOOC, HyperCharge).
 AI LOGIC: If NOT NULL, standard USB-PD chargers will be significantly slower than the "charging_power" value.';

COMMENT ON COLUMN mobile_specs.charging_specs.charger_in_box IS 
'DEFINITION: Boolean flag indicating if the power brick is included.
 AI LOGIC: High user-sentiment factor. If FALSE, warn the user they need to buy a charger.';

-- WIRELESS CHARGING
COMMENT ON COLUMN mobile_specs.charging_specs.wireless_charging IS 
'DEFINITION: Boolean availability flag.';

COMMENT ON COLUMN mobile_specs.charging_specs.wireless_charging_power IS 
'DEFINITION: Maximum wireless charging speed.
 UNIT: Watts (W).
 AI LOGIC: usually significantly lower than wired speed.';

COMMENT ON COLUMN mobile_specs.charging_specs.wireless_charging_standard_id IS 
'DEFINITION: FK to Wireless Standard (Qi, Qi2).
 AI LOGIC: "Qi2" implies magnetic attachment support (Android''s MagSafe equivalent).';

-- REVERSE WIRELESS
COMMENT ON COLUMN mobile_specs.charging_specs.reverse_wireless_charging IS 
'DEFINITION: Boolean capability to charge other devices (buds/watch) on the phone back.';

COMMENT ON COLUMN mobile_specs.charging_specs.reverse_wireless_charging_power IS 
'DEFINITION: Speed of reverse charging.
 UNIT: Watts (W).
 AI LOGIC: Usually low (4.5W - 10W). Emergency use only.';

COMMENT ON COLUMN mobile_specs.charging_specs.battery_and_charging_features IS 
'DEFINITION: Marketing features (e.g., "Bypass Charging", "Optimized Charging 2.0").
 AI LOGIC: Keyword search for "Bypass Charging" (great for gamers).';

-- Indexes
CREATE INDEX idx_charging_battery ON mobile_specs.charging_specs(battery_capacity);
CREATE INDEX idx_charging_power ON mobile_specs.charging_specs(charging_power);
CREATE INDEX idx_charging_proprietary ON mobile_specs.charging_specs(proprietary_charging_id);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('charging_specs', 'lookup_cable_types', 'lookup_battery_types', 'lookup_charger_technologies', 'lookup_wireless_charging_standards', 'lookup_proprietary_charging')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;

-- Step 9.3: JUNCTION TABLE: PHONE TO CHARGER TECHNOLOGIES (MANY-TO-MANY)

CREATE TABLE mobile_specs.phone_charger_technologies (
    model_id INTEGER NOT NULL,
    technology_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Composite Primary Key
    PRIMARY KEY (model_id, technology_id),
    
    -- Foreign Keys
    CONSTRAINT fk_phone_charger_tech_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_charger_tech_technology 
        FOREIGN KEY (technology_id) 
        REFERENCES mobile_specs.lookup_charger_technologies(technology_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_charger_technologies_timestamp
    BEFORE UPDATE ON mobile_specs.phone_charger_technologies
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_charger_technologies
COMMENT ON TABLE mobile_specs.phone_charger_technologies IS 
'ENTITY: Junction table linking phones to supported charging protocols.
 RELATIONSHIP: Many-to-Many (One Phone <-> Many Standards).
 EXAMPLES: A phone might support "PD 3.0", "QC 4.0", and "PPS" simultaneously.
 GOVERNANCE: SAFE.
 - Admin AI can link multiple standards to a single phone.
 - CRITICAL CONTEXT: This table defines COMPATIBILITY (what chargers "work"), not necessarily the max speed. 
 - Use this to answer queries like "Does this phone support Power Delivery?".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_charger_technologies.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.
 AI LOGIC: Parent container for the standards.';

COMMENT ON COLUMN mobile_specs.phone_charger_technologies.technology_id IS 
'DEFINITION: Foreign Key to the charging protocol (PD, PPS, QC).
 AI LOGIC: 
 - "PPS" (Programmable Power Supply): Key indicator for efficient, cool charging with modern 3rd-party bricks.
 - "PD 3.0": The universal standard for decent speed (18W-30W) on almost any USB-C charger.';

-- Indexes
CREATE INDEX idx_phone_charger_tech_technology ON mobile_specs.phone_charger_technologies(technology_id);

-- Verify
SELECT * FROM mobile_specs.phone_charger_technologies LIMIT 5;
-- Step 10: Audio table
-- Step 10.1: AUDIO CODECS LOOKUP TABLE

CREATE TABLE mobile_specs.lookup_audio_codecs (
    codec_id SERIAL PRIMARY KEY,
    codec_name VARCHAR(40) NOT NULL UNIQUE,
    codec_type VARCHAR(30) NOT NULL,  -- 'Standard (Lossy)', 'High-Res (Lossless)', 'Bluetooth (Wireless)', 'Surround/Spatial', 'Specialized/Legacy'
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,

    CONSTRAINT chk_codec_type CHECK (
        codec_type IN (
            'Standard (Lossy)',
            'High-Res (Lossless)',
            'Bluetooth (Wireless)',
            'Surround/Spatial',
            'Specialized/Legacy'
        )
    )
);

-- Trigger 
CREATE TRIGGER set_lookup_audio_codecs_timestamp 
    BEFORE UPDATE ON mobile_specs.lookup_audio_codecs
    FOR EACH ROW 
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_audio_codecs
COMMENT ON TABLE mobile_specs.lookup_audio_codecs IS 
'ENTITY: Registry of digital audio compression formats and transmission standards.
 EXAMPLES: "AAC", "LDAC", "Dolby Atmos", "MP3".
 GOVERNANCE: RESTRICTED.
 - Admin AI must classify codecs strictly by their technical capability using the "codec_type" categories.
 - RELATIONSHIP: Many-to-Many via "phone_audio_codecs".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_audio_codecs.codec_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_audio_codecs.codec_name IS 
'DEFINITION: The official technical or marketing name.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "LDAC" / "LHDC": Indicators of High-Res Wireless Audio.
 - "aptX": Qualcomm''s proprietary stack (Low Latency).';

COMMENT ON COLUMN mobile_specs.lookup_audio_codecs.codec_type IS 
'DEFINITION: The functional category of the codec.
 VALUES: 
 - "Standard (Lossy)": Basic compression (MP3, AAC, SBC).
 - "High-Res (Lossless)": Audiophile formats (FLAC, ALAC, DSD).
 - "Bluetooth (Wireless)": Transmission codecs (LDAC, aptX Adaptive).
 - "Surround/Spatial": Immersive 3D audio (Dolby Atmos, DTS:X, 360 Reality Audio).
 - "Specialized/Legacy": Voice-specific or outdated formats (AMR-WB, WMA).
 AI LOGIC: Critical for segmenting "Audiophile" vs "Casual" vs "Cinema" audio experiences.';

COMMENT ON COLUMN mobile_specs.lookup_audio_codecs.description IS 
'DEFINITION: Technical details (Bitrate, Sampling Rate).';

INSERT INTO mobile_specs.lookup_audio_codecs (codec_name, codec_type, description) VALUES

-- Standard (Lossy) - Streaming and Voice
('MP3', 'Standard (Lossy)', 'MPEG Audio Layer 3'),
('AAC', 'Standard (Lossy)', 'Advanced Audio Coding'),
('AAC+', 'Standard (Lossy)', 'High Efficiency AAC (HE-AAC)'),
('eAAC+', 'Standard (Lossy)', 'Enhanced AAC+ (HE-AAC v2)'),
('WMA', 'Standard (Lossy)', 'Windows Media Audio'),
('OGG', 'Standard (Lossy)', 'Ogg Vorbis'),
('OPUS', 'Standard (Lossy)', 'Opus Interactive Audio Codec'),
('AMR', 'Standard (Lossy)', 'Adaptive Multi-Rate'),
('AMR-WB', 'Standard (Lossy)', 'Adaptive Multi-Rate Wideband (G.722.2)'),

-- High-Res (Lossless) - Audiophile Quality
('FLAC', 'High-Res (Lossless)', 'Free Lossless Audio Codec'),
('ALAC', 'High-Res (Lossless)', 'Apple Lossless Audio Codec'),
('WAV', 'High-Res (Lossless)', 'Waveform Audio File Format (LPCM)'),
('AIFF', 'High-Res (Lossless)', 'Audio Interchange File Format'),
('DFF', 'High-Res (Lossless)', 'DSD Interchange File Format'),
('DSF', 'High-Res (Lossless)', 'DSD Stream File (Direct Stream Digital)'),
('APE', 'High-Res (Lossless)', 'Monkey''s Audio'),
('WV', 'High-Res (Lossless)', 'WavPack'),

-- Bluetooth (Wireless) - Critical for Wireless Queries
('SBC', 'Bluetooth (Wireless)', 'Subband Codec (standard Bluetooth)'),
('aptX', 'Bluetooth (Wireless)', 'Qualcomm aptX'),
('aptX HD', 'Bluetooth (Wireless)', 'Qualcomm aptX HD'),
('aptX Adaptive', 'Bluetooth (Wireless)', 'Qualcomm aptX Adaptive'),
('aptX Lossless', 'Bluetooth (Wireless)', 'Qualcomm aptX Lossless'),
('LDAC', 'Bluetooth (Wireless)', 'Sony LDAC Hi-Res Bluetooth'),
('LHDC', 'Bluetooth (Wireless)', 'Low Latency High-Definition Audio Codec (HWA)'),
('LC3', 'Bluetooth (Wireless)', 'Low Complexity Communication Codec'),
('Samsung Seamless', 'Bluetooth (Wireless)', 'Samsung Seamless Codec'),
('Samsung Scalable', 'Bluetooth (Wireless)', 'Samsung Scalable Codec (SSC)'),

-- Specialized/Legacy - Ringtones, VoIP, System Sounds
('MIDI', 'Specialized/Legacy', 'Musical Instrument Digital Interface'),
('MID', 'Specialized/Legacy', 'MIDI File Format'),
('XMF', 'Specialized/Legacy', 'Extensible Music Format'),
('MXMF', 'Specialized/Legacy', 'Mobile XMF'),
('IMY', 'Specialized/Legacy', 'iMelody Ringtone Format'),
('RTTTL', 'Specialized/Legacy', 'Ring Tone Text Transfer Language'),
('RTX', 'Specialized/Legacy', 'Exchangeable Ringtone Format'),
('OTA', 'Specialized/Legacy', 'Over The Air Ringtone Format'),
('G.711', 'Specialized/Legacy', 'ITU-T G.711 VoIP Codec'),
('G.722', 'Specialized/Legacy', 'ITU-T G.722 Wideband VoIP'),
('G.729', 'Specialized/Legacy', 'ITU-T G.729 VoIP Codec'),

-- Surround/Spatial - Immersive Audio
('Dolby Digital', 'Surround/Spatial', 'Dolby Digital (AC-3)'),
('Dolby Digital Plus', 'Surround/Spatial', 'Dolby Digital Plus (E-AC-3)'),
('Dolby Atmos', 'Surround/Spatial', 'Dolby Atmos Spatial Audio'),
('DTS', 'Surround/Spatial', 'DTS Digital Surround'),
('DTS:X', 'Surround/Spatial', 'DTS:X Object-Based Surround')
ON CONFLICT (codec_name) DO NOTHING;

-- Create index on codec_type for filtering
CREATE INDEX idx_audio_codecs_type ON mobile_specs.lookup_audio_codecs(codec_type);

-- Verify - show all codecs grouped by type
SELECT codec_type, COUNT(*) as codec_count, STRING_AGG(codec_name, ', ' ORDER BY codec_name) as codecs
FROM mobile_specs.lookup_audio_codecs
GROUP BY codec_type
ORDER BY codec_type;

-- Step 10.2: MAIN AUDIO TABLE

CREATE TABLE mobile_specs.audio (
    audio_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL UNIQUE,
    
    -- Speakers
    speaker_count SMALLINT,
    speaker_positions TEXT,  -- "Bottom firing, Earpiece (stereo setup)"
    
    -- Microphones
    microphone_count SMALLINT,
    microphone_positions TEXT,  -- "Bottom, Top (noise cancellation)"
    
    -- Audio Jack
    has_3_5mm_jack BOOLEAN NOT NULL DEFAULT FALSE,
    
    -- Additional Audio Features
    audio_features TEXT,  -- "Dolby Atmos, Stereo speakers, Hi-Res audio certified"
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Key
    CONSTRAINT fk_audio_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    -- Constraints
    CONSTRAINT chk_speaker_count CHECK (speaker_count IS NULL OR speaker_count BETWEEN 1 AND 10),
    CONSTRAINT chk_microphone_count CHECK (microphone_count IS NULL OR microphone_count BETWEEN 1 AND 10)
);

-- Trigger
CREATE TRIGGER set_audio_timestamp
    BEFORE UPDATE ON mobile_specs.audio
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.audio
COMMENT ON TABLE mobile_specs.audio IS 
'ENTITY: Physical audio hardware configuration (Speakers, Microphones, Ports).
 RELATIONSHIP: One-to-One with mobile_specs.phones.
 GOVERNANCE: RESTRICTED.
 - Admin AI must verify physical ports visually or via official specs (do not hallucinate a 3.5mm jack on flagships).
 - "Audio Features" here is for HARDWARE-specific traits (e.g., "Tuned by JBL"). Software codecs go in the "phone_audio_codecs" table.
 SAFETY: Deletion Cascades on Phone deletion.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.audio.audio_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.audio.model_id IS 
'DEFINITION: Foreign Key linking to the parent phone.
 CONSTRAINTS: Unique (1:1 Relationship).';

-- SPEAKERS
COMMENT ON COLUMN mobile_specs.audio.speaker_count IS 
'DEFINITION: Total number of physical speaker units.
 AI LOGIC: 
 - 1 = Mono (Budget).
 - 2 = Stereo (Standard).
 - 4 = Quad Speakers (Tablet/Foldable Premium).
 - Use this to answer "Does it have stereo speakers?".';

COMMENT ON COLUMN mobile_specs.audio.speaker_positions IS 
'DEFINITION: Location of the speakers.
 EXAMPLE: "Bottom firing + Earpiece", "Symmetrical dual front-facing".
 AI LOGIC: "Front-facing" is a premium trait for gamers (no hand blocking).';

-- MICROPHONES
COMMENT ON COLUMN mobile_specs.audio.microphone_count IS 
'DEFINITION: Total number of microphones on the chassis.
 AI LOGIC: Higher count (3+) implies better noise cancellation and "Audio Zoom" capabilities for video.';

COMMENT ON COLUMN mobile_specs.audio.microphone_positions IS 
'DEFINITION: Physical placement of mics (Top, Bottom, Camera module).';

-- PORTS
COMMENT ON COLUMN mobile_specs.audio.has_3_5mm_jack IS 
'DEFINITION: Boolean flag for the presence of a dedicated 3.5mm headphone port.
 AI LOGIC: 
 - CRITICAL FILTER: High priority for Audiophiles, Gamers, and Budget buyers.
 - If FALSE, do not imply compatibility with wired aux without an adapter.';

-- EXTRAS
COMMENT ON COLUMN mobile_specs.audio.audio_features IS 
'DEFINITION: Catch-all for audio hardware branding or specific processing features.
 EXAMPLE: "Tuned by Harman Kardon", "OZO Audio Recording", "Audio Zoom".
 AI LOGIC: Keyword search for Brand Partnerships (JBL, Bose, Harman).';

-- Indexes
CREATE INDEX idx_audio_speaker_count ON mobile_specs.audio(speaker_count);
CREATE INDEX idx_audio_has_jack ON mobile_specs.audio(has_3_5mm_jack);

-- Step 10.3: JUNCTION TABLE: PHONE TO AUDIO CODECS (MANY-TO-MANY)

CREATE TABLE mobile_specs.phone_audio_codecs (
    model_id INTEGER NOT NULL,
    codec_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Composite Primary Key
    PRIMARY KEY (model_id, codec_id),
    
    -- Foreign Keys
    CONSTRAINT fk_phone_codec_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_codec_codec 
        FOREIGN KEY (codec_id) 
        REFERENCES mobile_specs.lookup_audio_codecs(codec_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_audio_codecs_timestamp
    BEFORE UPDATE ON mobile_specs.phone_audio_codecs
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_audio_codecs
COMMENT ON TABLE mobile_specs.phone_audio_codecs IS 
'ENTITY: Junction table linking phones to supported audio codecs and standards.
 RELATIONSHIP: Many-to-Many (One Phone <-> Many Codecs).
 EXAMPLES: A Sony Xperia might link to "LDAC", "DSEE Ultimate", and "360 Reality Audio".
 GOVERNANCE: SAFE.
 - Admin AI can link multiple codecs to a single phone.
 - CRITICAL CONTEXT: This defines SOFTWARE/FIRMWARE support. 
 - Use this to answer: "Does the Pixel 8 support Lossless Bluetooth audio?".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_audio_codecs.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.
 AI LOGIC: Parent container for the audio capabilities.';

COMMENT ON COLUMN mobile_specs.phone_audio_codecs.codec_id IS 
'DEFINITION: Foreign Key to the codec standard.
 AI LOGIC: 
 - "LDAC" / "aptX Adaptive": High priority for wireless audio queries.
 - "Dolby Atmos": High priority for movie/media consumption queries.';

-- Indexes for performance
CREATE INDEX idx_phone_codecs_model ON mobile_specs.phone_audio_codecs(model_id);
CREATE INDEX idx_phone_codecs_codec ON mobile_specs.phone_audio_codecs(codec_id);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('audio', 'lookup_audio_codecs', 'phone_audio_codecs')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;


-- Step 11: Sensor table
-- Step 11.1: SENSORS LOOKUP TABLE

CREATE TABLE mobile_specs.lookup_sensors (
    sensor_id SERIAL PRIMARY KEY,
    sensor_name VARCHAR(50) NOT NULL,
    sensor_category VARCHAR(30) NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL, 
     updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,

    CONSTRAINT chk_sensor_category CHECK (
        sensor_category IN (
            'Motion',
            'Position',
            'Environmental',
            'Optical',
            'Health',
            'Other'
        )
    )
);

CREATE UNIQUE INDEX idx_unique_sensor_name_lower ON mobile_specs.lookup_sensors (LOWER(sensor_name));

-- Trigger 
CREATE TRIGGER set_lookup_sensors_timestamp 
    BEFORE UPDATE ON mobile_specs.lookup_sensors
    FOR EACH ROW 
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_sensors
COMMENT ON TABLE mobile_specs.lookup_sensors IS 
'ENTITY: Registry of physical sensor hardware embedded in the device.
 EXAMPLES: "Accelerometer", "Gyroscope", "Barometer", "Color Spectrum Sensor".
 GOVERNANCE: RESTRICTED.
 - Admin AI must map marketing names (e.g., "Motion Engine") to the standard sensor types found here.
 - CATEGORIZATION: Use the "sensor_category" strictly to group capabilities (e.g., Navigation = Position).
 RELATIONSHIP: Many-to-Many via "phone_sensors".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_sensors.sensor_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_sensors.sensor_name IS 
'DEFINITION: The standard technical name of the sensor.
 CONSTRAINTS: Not Null.
 AI LOGIC: 
 - "Gyroscope": Critical for "Gaming" (aiming accuracy).
 - "Barometer": Critical for "Hiking/Outdoor" queries (elevation tracking).
 - "Proximity": Standard, but distinguish between "Physical" and "Virtual" if possible.';

COMMENT ON COLUMN mobile_specs.lookup_sensors.sensor_category IS 
'DEFINITION: The functional classification of the sensor.
 VALUES: 
 - "Motion": Accelerometer, Gyroscope. (Gaming/Gestures)
 - "Position": GPS, Compass/Magnetometer. (Navigation)
 - "Environmental": Barometer, Thermometer. (Weather/Altitude)
 - "Optical": Light sensor, Color Spectrum. (Screen/Camera adjust)
 - "Health": Heart Rate, SpO2 (rare on phones now).
 AI LOGIC: Use these categories to bundle features in summaries (e.g., "Full suite of Motion sensors").';

COMMENT ON COLUMN mobile_specs.lookup_sensors.description IS 
'DEFINITION: Technical explanation of what the sensor measures.';

INSERT INTO mobile_specs.lookup_sensors (sensor_name, sensor_category, description) VALUES
-- Motion Sensors
('Accelerometer', 'Motion', 'Detects device acceleration and orientation'),
('Gyroscope', 'Motion', 'Measures rotation and angular velocity'),
('Gravity Sensor', 'Motion', 'Detects gravity direction'),
('Linear Acceleration', 'Motion', 'Measures acceleration without gravity'),
('Rotation Vector', 'Motion', 'Combines accelerometer, gyroscope, and magnetometer'),

-- Position Sensors
('Magnetometer', 'Position', 'Compass - detects magnetic field'),
('Proximity Sensor', 'Position', 'Detects nearby objects'),
('Barometer', 'Position', 'Measures atmospheric pressure for altitude'),
('GPS', 'Position', 'Global Positioning System'),
('Hall Sensor', 'Position', 'Detects magnetic fields (flip covers)'),

-- Environmental Sensors
('Ambient Light Sensor', 'Environmental', 'Auto-brightness adjustment'),
('Color Temperature Sensor', 'Environmental', 'Adjusts display color temperature'),
('Temperature Sensor', 'Environmental', 'Measures ambient temperature'),
('Humidity Sensor', 'Environmental', 'Measures relative humidity'),

-- Optical Sensors
('ToF Sensor', 'Optical', 'Time of Flight - depth sensing'),
('Laser AF Sensor', 'Optical', 'Laser autofocus for camera'),
('Flicker Sensor', 'Optical', 'Detects light flicker'),

-- Health Sensors
('Heart Rate Sensor', 'Health', 'Measures heart rate (PPG sensor)'),
('SpO2 Sensor', 'Health', 'Blood oxygen level sensor'),
('Skin Temperature Sensor', 'Health', 'Body temperature measurement'),

-- Other Sensors
('IR Blaster', 'Other', 'Infrared transmitter for remote control'),
('E-Compass', 'Other', 'Electronic compass'),
('Pedometer', 'Other', 'Step counter'),
('Ultrasonic Sensor', 'Other', 'Ultrasonic proximity/distance measurement')
ON CONFLICT (LOWER(sensor_name)) DO NOTHING;

-- Step 11.2: MAIN SENSORS TABLE

CREATE TABLE mobile_specs.sensors (
    model_id INTEGER PRIMARY KEY,
    
    -- Fingerprint Sensor (Special - needs detailed description)
    fingerprint_sensor VARCHAR(100) CHECK (fingerprint_sensor IS NULL OR length(trim(fingerprint_sensor)) > 0),  -- "Under-display ultrasonic", "Side-mounted capacitive", "Rear-mounted"
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Key
    CONSTRAINT fk_sensors_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_sensors_timestamp
    BEFORE UPDATE ON mobile_specs.sensors
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.sensors
-- RECOMMENDATION: Rename to 'mobile_specs.biometrics' for clarity.
COMMENT ON TABLE mobile_specs.sensors IS 
'ENTITY: Dedicated storage for complex sensor implementations (specifically Biometric Security).
 RELATIONSHIP: One-to-One with mobile_specs.phones (One phone has one fingerprint specs).
 GOVERNANCE: RESTRICTED.
 - Admin AI must extract the specific *type* of sensor technology here.
 - NOTE: This table is for "How it works" (e.g., Ultrasonic vs Optical). The boolean check "Does it have a Gyro?" belongs in a separate junction table.
 SAFETY: Deletion Cascades on Phone deletion.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.sensors.model_id IS 
'DEFINITION: Primary Key & Foreign Key.
 CONSTRAINTS: Unique (1:1 Relationship).
 AI LOGIC: Links these details directly to the phone model.';

COMMENT ON COLUMN mobile_specs.sensors.fingerprint_sensor IS 
'DEFINITION: Technology and location of the fingerprint scanner.
 VALUES: "Under-display (Ultrasonic)", "Under-display (Optical)", "Side-mounted", "Rear-mounted".
 AI LOGIC: 
 - "Ultrasonic": Premium (Samsung flagships). Works with wet fingers/dirt.
 - "Optical": Standard mid-range. Uses light, slower.
 - "Side-mounted": Often found on Foldables (practicality) or Budget phones (LCD screens).';

-- Step 11.3: JUNCTION TABLE: PHONE TO SENSORS (MANY-TO-MANY)

CREATE TABLE mobile_specs.phone_sensors (
    model_id INTEGER NOT NULL,
    sensor_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    -- Composite Primary Key
    PRIMARY KEY (model_id, sensor_id),
    
    -- Foreign Keys
    CONSTRAINT fk_phone_sensor_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_sensor_sensor 
        FOREIGN KEY (sensor_id) 
        REFERENCES mobile_specs.lookup_sensors(sensor_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_sensors_timestamp
    BEFORE UPDATE ON mobile_specs.phone_sensors
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_sensors
COMMENT ON TABLE mobile_specs.phone_sensors IS 
'ENTITY: Junction table linking phones to the sensors they possess.
 RELATIONSHIP: Many-to-Many (One Phone <-> Many Sensors).
 GOVERNANCE: SAFE.
 - Admin AI uses this table to map the *existence* of hardware.
 - CHECKLIST LOGIC: If a row exists here for (Phone A, Sensor B), then Phone A has Sensor B.
 - DISTINCT FROM BIOMETRICS: This table confirms "Has Fingerprint Sensor". The specific *type* (Ultrasonic vs Optical) is stored in the 1:1 "sensors" table.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_sensors.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.
 AI LOGIC: Parent container for the sensor suite.';

COMMENT ON COLUMN mobile_specs.phone_sensors.sensor_id IS 
'DEFINITION: Foreign Key to the standard sensor definition.
 AI LOGIC: 
 - Filter here for features like "Gyroscope" (Gaming) or "Barometer" (Hiking).
 - Do not look for "Software Sensors" (like Virtual Proximity) unless they are explicitly defined in the lookup table.';

-- Indexes
CREATE INDEX idx_phone_sensors_model ON mobile_specs.phone_sensors(model_id);
CREATE INDEX idx_phone_sensors_sensor ON mobile_specs.phone_sensors(sensor_id);
CREATE INDEX idx_lookup_sensors_category ON mobile_specs.lookup_sensors(sensor_category);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('sensors', 'lookup_sensors', 'phone_sensors')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;


-- Step 12: Connectivity table
-- Step 12.1: LOOKUP TABLES (ONE-TO-MANY)

-- WiFi Standards Lookup (with bands column)
CREATE TABLE mobile_specs.lookup_wifi_standards (
    wifi_id SERIAL PRIMARY KEY,
    wifi_standard VARCHAR(50) NOT NULL UNIQUE,
    default_bands VARCHAR(50),  -- "2.4GHz", "2.4GHz, 5GHz", "2.4GHz, 5GHz, 6GHz"
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger 
CREATE TRIGGER set_lookup_wifi_standards_timestamp 
    BEFORE UPDATE ON mobile_specs.lookup_wifi_standards 
    FOR EACH ROW 
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_wifi_standards
COMMENT ON TABLE mobile_specs.lookup_wifi_standards IS 
'ENTITY: Registry of Wireless LAN standards.
 EXAMPLES: "Wi-Fi 7", "Wi-Fi 6E", "Wi-Fi 6", "Wi-Fi 5 (ac)".
 GOVERNANCE: RESTRICTED.
 - Admin AI must distinguish "6" (2.4/5GHz) from "6E" (adds 6GHz band).
 - "Wi-Fi 7" (802.11be) is the current flagship standard.
 RELATIONSHIP: Referenced by mobile_specs.connectivity (wifi_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_wifi_standards.wifi_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_wifi_standards.wifi_standard IS 
'DEFINITION: The marketing generation name.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Wi-Fi 7": Top tier. Extremely high throughput.
 - "Wi-Fi 6E": High tier. Low congestion (6GHz support).
 - "Wi-Fi 5": Budget/Legacy.';

COMMENT ON COLUMN mobile_specs.lookup_wifi_standards.default_bands IS 
'DEFINITION: The frequency bands supported by the standard.
 EXAMPLE: "2.4GHz, 5GHz, 6GHz".
 AI LOGIC: Critical for "Tri-band router" compatibility queries.';

INSERT INTO mobile_specs.lookup_wifi_standards (wifi_standard, default_bands, description) VALUES
('Wi-Fi 7 (802.11be)', '2.4GHz, 5GHz, 6GHz', 'Wi-Fi 7 - up to 46 Gbps'),
('Wi-Fi 6E (802.11ax)', '2.4GHz, 5GHz, 6GHz', 'Wi-Fi 6E - 6 GHz band support'),
('Wi-Fi 6 (802.11ax)', '2.4GHz, 5GHz', 'Wi-Fi 6 - up to 9.6 Gbps'),
('Wi-Fi 5 (802.11ac)', '5GHz', 'Wi-Fi 5 - up to 3.5 Gbps'),
('Wi-Fi 4 (802.11n)', '2.4GHz, 5GHz', 'Wi-Fi 4 - up to 600 Mbps'),
('Wi-Fi (802.11b/g)', '2.4GHz', 'Legacy Wi-Fi standards')
ON CONFLICT (wifi_standard) DO NOTHING;

-- Bluetooth Versions Lookup
CREATE TABLE mobile_specs.lookup_bluetooth_versions (
    bluetooth_id SERIAL PRIMARY KEY,
    bluetooth_version VARCHAR(10) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger 
CREATE TRIGGER set_lookup_bluetooth_versions_timestamp 
    BEFORE UPDATE ON mobile_specs.lookup_bluetooth_versions 
    FOR EACH ROW 
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_bluetooth_versions
COMMENT ON TABLE mobile_specs.lookup_bluetooth_versions IS 
'ENTITY: Registry of Bluetooth protocol versions.
 EXAMPLES: "5.4", "5.3", "5.0", "4.2".
 GOVERNANCE: RESTRICTED.
 - Higher versions imply better energy efficiency and stability, not necessarily "better sound" (codecs do that).
 RELATIONSHIP: Referenced by mobile_specs.connectivity (bluetooth_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_bluetooth_versions.bluetooth_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_bluetooth_versions.bluetooth_version IS 
'DEFINITION: Version number.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "5.4" / "5.3": Modern standard. Supports "Auracast" (if hardware enabled).
 - "5.0": The baseline for modern connectivity.
 - < "5.0": Legacy/Obsolete.';

INSERT INTO mobile_specs.lookup_bluetooth_versions (bluetooth_version, description) VALUES
('5.4', 'Bluetooth 5.4 - latest version'),
('5.3', 'Bluetooth 5.3'),
('5.2', 'Bluetooth 5.2 - LE Audio support'),
('5.1', 'Bluetooth 5.1 - direction finding'),
('5.0', 'Bluetooth 5.0 - 2x speed, 4x range'),
('4.2', 'Bluetooth 4.2'),
('4.1', 'Bluetooth 4.1'),
('4.0', 'Bluetooth 4.0 - Low Energy')
ON CONFLICT (bluetooth_version) DO NOTHING;

-- USB Standards Lookup
CREATE TABLE mobile_specs.lookup_usb_standards (
    usb_id SERIAL PRIMARY KEY,
    usb_standard VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger 
CREATE TRIGGER set_lookup_usb_standards_timestamp 
    BEFORE UPDATE ON mobile_specs.lookup_usb_standards
    FOR EACH ROW 
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_usb_standards
COMMENT ON TABLE mobile_specs.lookup_usb_standards IS 
'ENTITY: Registry of physical wired data protocols.
 EXAMPLES: "USB 2.0", "USB 3.2 Gen 1", "USB 3.2 Gen 2", "USB 4".
 GOVERNANCE: RESTRICTED.
 - CRITICAL WARNING for AI: Do not confuse "USB Type-C" (The Connector) with "USB 3.0" (The Speed).
 - Many "Type-C" phones still use slow "USB 2.0" speeds.
 RELATIONSHIP: Referenced by mobile_specs.connectivity (usb_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_usb_standards.usb_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_usb_standards.usb_standard IS 
'DEFINITION: The data transfer speed standard.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "USB 2.0": SLOW (480Mbps). Standard on budget phones and base iPhones (15). No Video Out.
 - "USB 3.x": FAST (5Gbps+). Allows fast file transfer.
 - "USB 3.x" implies potential "DisplayPort / Video Out" support (check features).';

INSERT INTO mobile_specs.lookup_usb_standards (usb_standard, description) VALUES
('USB Type-C 4.0', 'USB4 - up to 40 Gbps'),
('USB Type-C 3.2 Gen 2x2', 'USB 3.2 Gen 2x2 - 20 Gbps'),
('USB Type-C 3.2 Gen 2', 'USB 3.2 Gen 2 - 10 Gbps'),
('USB Type-C 3.2 Gen 1', 'USB 3.2 Gen 1 - 5 Gbps'),
('USB Type-C 3.1', 'USB 3.1 - 10 Gbps'),
('USB Type-C 3.0', 'USB 3.0 - 5 Gbps'),
('USB Type-C 2.0', 'USB 2.0 - 480 Mbps'),
('Micro USB 2.0', 'Legacy Micro USB'),
('Lightning', 'Apple Lightning connector')
ON CONFLICT (usb_standard) DO NOTHING;

-- Step 12.2: LOOKUP TABLES (MANY-TO-MANY)

-- WiFi Technologies Lookup
CREATE TABLE mobile_specs.lookup_wifi_technologies (
    wifi_tech_id SERIAL PRIMARY KEY,
    technology_name VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger 
CREATE TRIGGER set_lookup_wifi_technologies_timestamp 
    BEFORE UPDATE ON mobile_specs.lookup_wifi_technologies
    FOR EACH ROW 
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_wifi_technologies
COMMENT ON TABLE mobile_specs.lookup_wifi_technologies IS 
'ENTITY: Registry of specific Wi-Fi sub-features and modulation techniques.
 EXAMPLES: "MU-MIMO", "MLO", "4x4 MIMO", "1024-QAM".
 GOVERNANCE: RESTRICTED.
 - Admin AI must distinguish between the *Generation* (Wi-Fi 7 - stored in lookup_wifi_standards) and the *Features* (MLO - stored here).
 - RELATIONSHIP: Many-to-Many via junction table.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_wifi_technologies.wifi_tech_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_wifi_technologies.technology_name IS 
'DEFINITION: Technical feature name.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "MLO" (Multi-Link Operation): The killer feature of Wi-Fi 7 (aggregates bands for speed).
 - "4x4 MIMO": Indicates flagship-grade antenna design (better signal than standard 2x2).
 - "Wi-Fi Direct": Standard feature, but useful for "File Sharing" queries.';

INSERT INTO mobile_specs.lookup_wifi_technologies (technology_name, description) VALUES
('ETH320', 'Extremely High Throughput 320 MHz channel width'),
('4096-QAM', '4096 Quadrature Amplitude Modulation'),
('1024-QAM', '1024 Quadrature Amplitude Modulation'),
('256-QAM', '256 Quadrature Amplitude Modulation'),
('MLO', 'Multi-Link Operation'),
('MU-MIMO', 'Multi-User Multiple Input Multiple Output'),
('SU-MIMO', 'Single-User Multiple Input Multiple Output'),
('2x2 MIMO', '2x2 MIMO antenna configuration'),
('4x4 MIMO', '4x4 MIMO antenna configuration'),
('8x8 MIMO', '8x8 MIMO antenna configuration'),
('OFDMA', 'Orthogonal Frequency Division Multiple Access'),
('Beamforming', 'Signal direction optimization'),
('TWT', 'Target Wake Time - power saving'),
('WPA3', 'Wi-Fi Protected Access 3 security'),
('Wi-Fi Direct', 'Peer-to-peer connection'),
('Wi-Fi Hotspot', 'Mobile hotspot capability')
ON CONFLICT (technology_name) DO NOTHING;

-- Location Services Lookup (updated)
CREATE TABLE mobile_specs.lookup_location_services (
    location_id SERIAL PRIMARY KEY,
    location_system VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger 
CREATE TRIGGER set_lookup_location_services_timestamp 
    BEFORE UPDATE ON mobile_specs.lookup_location_services
    FOR EACH ROW 
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_location_services
COMMENT ON TABLE mobile_specs.lookup_location_services IS 
'ENTITY: Registry of Satellite (GNSS) and terrestrial positioning systems.
 EXAMPLES: "GPS", "NavIC", "Galileo", "Dual-frequency GPS".
 GOVERNANCE: RESTRICTED.
 - REGIONAL PRIORITY: For this India-centric database, "NavIC" is a High-Value feature.
 - Admin AI must check for "Dual-band" or "L1+L5" text to assign the "Dual-frequency" tag.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_location_services.location_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_location_services.location_system IS 
'DEFINITION: The navigation constellation or method.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "NavIC": CRITICAL. Indian Regional Navigation Satellite System. Mandatory for government/regional compliance queries.
 - "Dual-frequency GPS": Essential for "City Navigation" (works better near skyscrapers).
 - "A-GPS": Standard/Legacy helper.';

INSERT INTO mobile_specs.lookup_location_services (location_system, description) VALUES
-- Satellite Navigation
('GPS', 'Global Positioning System (USA)'),
('GLONASS', 'Global Navigation Satellite System (Russia)'),
('Galileo', 'European Global Navigation Satellite System'),
('BDS', 'BeiDou Navigation Satellite System (China)'),
('QZSS', 'Quasi-Zenith Satellite System (Japan)'),
('NavIC', 'Navigation with Indian Constellation (India)'),
('A-GPS', 'Assisted GPS'),
('Dual-frequency GPS', 'L1+L5 bands for improved accuracy'),

-- Other Positioning
('Cellular Positioning', 'Cell tower triangulation'),
('WiFi Positioning', 'WiFi-based location'),
('iBeacon Micro-location', 'Bluetooth LE beacon positioning')
ON CONFLICT (location_system) DO NOTHING;

-- USB Features Lookup (updated)
CREATE TABLE mobile_specs.lookup_usb_features (
    feature_id SERIAL PRIMARY KEY,
    feature_name VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger 
CREATE TRIGGER set_lookup_usb_features_timestamp 
    BEFORE UPDATE ON mobile_specs.lookup_usb_features
    FOR EACH ROW 
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_usb_features
COMMENT ON TABLE mobile_specs.lookup_usb_features IS 
'ENTITY: Registry of functional capabilities over the USB-C port.
 EXAMPLES: "OTG", "DisplayPort", "Reverse Charging".
 GOVERNANCE: RESTRICTED.
 - Admin AI must verify "Video Out" capabilities explicitly. Just because a phone has USB-C does NOT mean it supports "DisplayPort".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_usb_features.feature_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_usb_features.feature_name IS 
'DEFINITION: The capability name.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "DisplayPort" / "TV Out": Critical for "Productivity" users (connecting to monitors).
 - "OTG": Standard, but confirms external drive support.
 - "Desktop Mode": Premium feature (Samsung DeX/Moto Smart connect).';

INSERT INTO mobile_specs.lookup_usb_features (feature_name, description) VALUES
('OTG', 'USB On-The-Go - connect peripherals'),
('DisplayPort', 'Video output via USB-C'),
('USB Power Delivery', 'Fast charging via USB-C'),
('Audio Adapter Accessory Mode', 'USB-C audio output'),
('Reverse Charging', 'Charge other devices'),
('Desktop Mode', 'Samsung DeX, Motorola Smart connect'),
('USB Tethering', 'Share internet connection via USB')
ON CONFLICT (feature_name) DO NOTHING;

-- Step 12.3: MAIN CONNECTIVITY TABLE

CREATE TABLE mobile_specs.connectivity (
    connectivity_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL UNIQUE,
    
    -- One-to-Many FKs
    wifi_id INTEGER,
    bluetooth_id INTEGER,
    usb_id INTEGER,
    
    -- Simple Booleans
    nfc BOOLEAN DEFAULT FALSE,
    uwb BOOLEAN DEFAULT FALSE,
    ir_blaster BOOLEAN DEFAULT FALSE,
    wifi_hotspot BOOLEAN DEFAULT TRUE,  -- NEW: Most phones support hotspot
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_connectivity_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_connectivity_wifi 
        FOREIGN KEY (wifi_id) 
        REFERENCES mobile_specs.lookup_wifi_standards(wifi_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_connectivity_bluetooth 
        FOREIGN KEY (bluetooth_id) 
        REFERENCES mobile_specs.lookup_bluetooth_versions(bluetooth_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_connectivity_usb 
        FOREIGN KEY (usb_id) 
        REFERENCES mobile_specs.lookup_usb_standards(usb_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_connectivity_timestamp
    BEFORE UPDATE ON mobile_specs.connectivity
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.connectivity
COMMENT ON TABLE mobile_specs.connectivity IS 
'ENTITY: The central hub for wireless and wired communication standards.
 RELATIONSHIP: One-to-One with mobile_specs.phones.
 GOVERNANCE: RESTRICTED.
 - Admin AI must verify the *highest* supported standard (e.g., if a phone supports Wi-Fi 6 and 5, store Wi-Fi 6).
 - CRITICAL CHECK: "Type-C" does NOT mean "USB 3.0". Check the data transfer rate to assign the correct "usb_id".
 SAFETY: Deletion Cascades on Phone deletion.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.connectivity.connectivity_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.connectivity.model_id IS 
'DEFINITION: Foreign Key linking to the parent phone.
 CONSTRAINTS: Unique (1:1 Relationship).';

-- STANDARDS (Foreign Keys)
COMMENT ON COLUMN mobile_specs.connectivity.wifi_id IS 
'DEFINITION: FK to the highest supported Wi-Fi Generation.
 AI LOGIC: 
 - "Wi-Fi 7/6E": Flagship territory.
 - "Wi-Fi 5": Budget territory.
 - Used for "Fast Internet" sorting.';

COMMENT ON COLUMN mobile_specs.connectivity.bluetooth_id IS 
'DEFINITION: FK to the Bluetooth Core Specification version.
 AI LOGIC: Newer versions (5.3+) imply better battery life and stability for wearables.';

COMMENT ON COLUMN mobile_specs.connectivity.usb_id IS 
'DEFINITION: FK to the physical data transfer standard.
 AI LOGIC: 
 - CRITICAL FILTER: Differentiates "Pro" phones from base models.
 - USB 2.0 = Slow transfer, No Video Out.
 - USB 3.x = Fast transfer, Potential Video Out.';

-- HARDWARE FEATURES
COMMENT ON COLUMN mobile_specs.connectivity.nfc IS 
'DEFINITION: Near Field Communication boolean.
 AI LOGIC: 
 - MANDATORY for "Tap to Pay" (Google Wallet, Contactless Card payments).
 - Often region-dependent (Global variants have it, some Indian budget variants might not - Verify carefully).';

COMMENT ON COLUMN mobile_specs.connectivity.uwb IS 
'DEFINITION: Ultra-Wideband chip boolean.
 AI LOGIC: 
 - "Precision Finding": Used for Digital Car Keys and Tracker finding (AirTags/SmartTag).
 - Feature mostly exclusive to Top-Tier Flagships (Pro iPhones, S-Series Ultra).';

COMMENT ON COLUMN mobile_specs.connectivity.ir_blaster IS 
'DEFINITION: Infrared Transmitter boolean.
 AI LOGIC: 
 - "Universal Remote": Allows the phone to control TVs/ACs.
 - Highly valued feature in Xiaomi/Poco/Redmi community. 
 - If TRUE, explicitly mention "Can control TV/AC" in summaries.';

COMMENT ON COLUMN mobile_specs.connectivity.wifi_hotspot IS 
'DEFINITION: Boolean capability to share internet.
 AI LOGIC: Almost always TRUE for modern smartphones.';

-- Indexes
CREATE INDEX idx_connectivity_wifi ON mobile_specs.connectivity(wifi_id);
CREATE INDEX idx_connectivity_bluetooth ON mobile_specs.connectivity(bluetooth_id);
CREATE INDEX idx_connectivity_usb ON mobile_specs.connectivity(usb_id);
CREATE INDEX idx_connectivity_nfc ON mobile_specs.connectivity(nfc);
CREATE INDEX idx_connectivity_uwb ON mobile_specs.connectivity(uwb);

-- Verify all tables
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('connectivity', 'lookup_wifi_standards', 'lookup_bluetooth_versions', 
                     'lookup_usb_standards', 'lookup_wifi_technologies', 'lookup_location_services', 
                     'lookup_usb_features', 'phone_wifi_technologies', 'phone_location_services', 
                     'phone_usb_features')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;

-- Step 12.4: JUNCTION TABLES (MANY-TO-MANY)

-- Phone to WiFi Technologies
CREATE TABLE mobile_specs.phone_wifi_technologies (
    model_id INTEGER NOT NULL,
    wifi_tech_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, wifi_tech_id),
    
    CONSTRAINT fk_phone_wifi_tech_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_wifi_tech_technology 
        FOREIGN KEY (wifi_tech_id) 
        REFERENCES mobile_specs.lookup_wifi_technologies(wifi_tech_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_wifi_technologies_timestamp
    BEFORE UPDATE ON mobile_specs.phone_wifi_technologies
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_wifi_technologies
COMMENT ON TABLE mobile_specs.phone_wifi_technologies IS 
'ENTITY: Junction table linking phones to specific Wi-Fi capabilities.
 RELATIONSHIP: Many-to-Many (One Phone <-> Many Wi-Fi Features).
 EXAMPLES: Linking a phone to "MU-MIMO", "MLO", "1024-QAM".
 GOVERNANCE: SAFE.
 - Admin AI uses this to list the *technical* capabilities beyond just the standard generation.
 - LOGIC: Use this to confirm high-performance features like "4x4 MIMO" for gaming queries.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_wifi_technologies.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_wifi_technologies.wifi_tech_id IS 
'DEFINITION: Foreign Key to the specific Wi-Fi feature (e.g., MLO).';

CREATE INDEX idx_phone_wifi_tech_model ON mobile_specs.phone_wifi_technologies(model_id);
CREATE INDEX idx_phone_wifi_tech_technology ON mobile_specs.phone_wifi_technologies(wifi_tech_id);

-- Phone to Location Services
CREATE TABLE mobile_specs.phone_location_services (
    model_id INTEGER NOT NULL,
    location_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, location_id),
    
    CONSTRAINT fk_phone_location_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_location_service 
        FOREIGN KEY (location_id) 
        REFERENCES mobile_specs.lookup_location_services(location_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_location_services_timestamp
    BEFORE UPDATE ON mobile_specs.phone_location_services
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_location_services
COMMENT ON TABLE mobile_specs.phone_location_services IS 
'ENTITY: Junction table linking phones to supported Navigation Satellite Systems (GNSS).
 RELATIONSHIP: Many-to-Many.
 EXAMPLES: Linking a phone to "GPS", "NavIC", "Galileo".
 GOVERNANCE: RESTRICTED.
 - CRITICAL FOR INDIA: Admin AI must explicitly check for and link "NavIC" if supported.
 - LOGIC: Answers queries like "Does this phone support Indian GPS?".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_location_services.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_location_services.location_id IS 
'DEFINITION: Foreign Key to the satellite system (e.g., NavIC).';

CREATE INDEX idx_phone_location_model ON mobile_specs.phone_location_services(model_id);
CREATE INDEX idx_phone_location_service ON mobile_specs.phone_location_services(location_id);

-- Phone to USB Features
CREATE TABLE mobile_specs.phone_usb_features (
    model_id INTEGER NOT NULL,
    feature_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, feature_id),
    
    CONSTRAINT fk_phone_usb_feat_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_usb_feat_feature 
        FOREIGN KEY (feature_id) 
        REFERENCES mobile_specs.lookup_usb_features(feature_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_usb_features_timestamp
    BEFORE UPDATE ON mobile_specs.phone_usb_features
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_usb_features
COMMENT ON TABLE mobile_specs.phone_usb_features IS 
'ENTITY: Junction table linking phones to specific USB-C capabilities.
 RELATIONSHIP: Many-to-Many.
 EXAMPLES: Linking a phone to "OTG", "DisplayPort", "Reverse Charging".
 GOVERNANCE: RESTRICTED.
 - Admin AI must not assume these features exist just because the port is USB-C.
 - LOGIC: 
   - Check here for "DisplayPort" to answer "Can I connect this to a TV via cable?".
   - Check here for "OTG" to answer "Can I use a pen drive?".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_usb_features.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_usb_features.feature_id IS 
'DEFINITION: Foreign Key to the USB feature (e.g., DisplayPort).';


CREATE INDEX idx_phone_usb_feat_model ON mobile_specs.phone_usb_features(model_id);
CREATE INDEX idx_phone_usb_feat_feature ON mobile_specs.phone_usb_features(feature_id);


-- Step 13: Network table
-- Step 13.1: SIM CONFIGURATIONS LOOKUP

CREATE TABLE mobile_specs.lookup_sim_configurations (
    sim_config_id SERIAL PRIMARY KEY,
    configuration_name VARCHAR(100) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_sim_configurations_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_sim_configurations
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_sim_configurations
COMMENT ON TABLE mobile_specs.lookup_sim_configurations IS 
'ENTITY: Registry of SIM card slot arrangements and eSIM capabilities.
 EXAMPLES: "Dual SIM (Nano-SIM, dual stand-by)", "Nano-SIM + eSIM", "Hybrid SIM".
 GOVERNANCE: RESTRICTED.
 - REGIONAL WARNING: SIM configurations often vary by region (e.g., US iPhones = eSIM only; Indian iPhones = Nano + eSIM).
 - Admin AI must verify the specific "Indian Unit" specs when possible.
 RELATIONSHIP: Referenced by mobile_specs.network (sim_config_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_sim_configurations.sim_config_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_sim_configurations.configuration_name IS 
'DEFINITION: The descriptive marketing name of the slot layout.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Hybrid SIM": CRITICAL FLAG. Means the user must choose between a 2nd SIM OR a MicroSD card. They cannot have both.
 - "Dual Stand-by": Standard. Both lines active for calls.
 - "eSIM": High value for travelers. Check if the phone supports "Dual eSIM" or just "One Physical + One eSIM".';

COMMENT ON COLUMN mobile_specs.lookup_sim_configurations.description IS 
'DEFINITION: Technical explanation of the slot behavior.';

INSERT INTO mobile_specs.lookup_sim_configurations (configuration_name, description) VALUES
('Single SIM (Nano-SIM)', 'Single nano-SIM card slot'),
('Dual SIM (Nano-SIM, dual stand-by)', 'Two nano-SIM slots, both active simultaneously'),
('Dual SIM (Nano-SIM, single stand-by)', 'Two nano-SIM slots, one active at a time'),
('eSIM only', 'Only eSIM, no physical SIM slot'),
('Nano-SIM + eSIM', 'One physical nano-SIM + one eSIM'),
('Dual eSIM', 'Two eSIM profiles, no physical SIM'),
('Dual SIM + eSIM', 'Two nano-SIM slots + one eSIM'),
('Hybrid SIM (Nano-SIM + microSD)', 'Second slot can be nano-SIM or microSD'),
('Triple SIM', 'Three SIM card slots (rare)')
ON CONFLICT (configuration_name) DO NOTHING;

-- Step 13.2: MASTER NETWORK BANDS LOOKUP (4G + 5G) AND CELLULAR FEATURES (MANY TO MANY) 

CREATE TABLE mobile_specs.lookup_cellular_features (
    feature_id SERIAL PRIMARY KEY,
    feature_name VARCHAR(100) NOT NULL UNIQUE,
    category VARCHAR(50) NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_cellular_features_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_cellular_features
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_cellular_features
COMMENT ON TABLE mobile_specs.lookup_cellular_features IS 
'ENTITY: Registry of specific modem capabilities and network operation modes.
 EXAMPLES: "5G SA", "Carrier Aggregation", "Satellite SOS".
 GOVERNANCE: RESTRICTED.
 - SCOPE: Technical features defining *how* the connection works (unlike "bands" which define *where* it works).
 - RELATIONSHIP: Many-to-Many via "phone_cellular_features".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_cellular_features.feature_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_cellular_features.feature_name IS 
'DEFINITION: The technical marketing name.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "5G SA" (Standalone): CRITICAL. Required for "Jio True 5G" full compatibility.
 - "Carrier Aggregation": Key indicator of data speed consistency.
 - "Satellite Emergency": Flagship-tier safety feature (iPhone 14+, Pixel 9+).';

COMMENT ON COLUMN mobile_specs.lookup_cellular_features.category IS 
'DEFINITION: Functional grouping.
 VALUES: "5G Mode", "Throughput", "Antenna", "Emergency", "SIM Capability".
 AI LOGIC: Helps group features in summaries (e.g., "Advanced Connectivity Suite").';

COMMENT ON COLUMN mobile_specs.lookup_cellular_features.description IS 
'DEFINITION: Technical explanation of the feature.';

INSERT INTO mobile_specs.lookup_cellular_features (feature_name, category, description) VALUES
-- 5G MODES
('5G NSA', '5G Mode',
 'Non-Standalone 5G. Uses 4G LTE core with 5G data. Most early and budget 5G phones.'),
('5G SA', '5G Mode',
 'Standalone 5G. Uses native 5G core. Required for VoNR and low-latency networks.'),
('5G Dual Connectivity (EN-DC) (LTE + NR Dual Connectivity)', '5G Mode',
 'Simultaneous 4G + 5G connectivity for higher throughput.'),

-- ANTENNA & THROUGHPUT
('Carrier Aggregation', 'Throughput',
 'Combines multiple LTE or NR bands for higher data speeds.'),
('4x4 MIMO (Cellular)', 'Antenna',
 'Four-antenna cellular configuration. Improves speed and signal stability.'),
('2x2 MIMO (Cellular)', 'Antenna',
 'Standard dual-antenna cellular configuration.'),

-- ADVANCED / FLAGSHIP
('5G Advanced Ready', 'Future',
 'Indicates modem capability aligned with 3GPP Release 18+ (marketing dependent).'),
('Satellite Emergency Messaging', 'Emergency',
 'Ability to send SOS messages via satellite when no cellular network is available.'),
-- SIM / STANDBY
('Dual 5G Standby', 'SIM Capability',
 'Both SIMs can remain on 5G networks simultaneously.')
ON CONFLICT (feature_name) DO NOTHING;


CREATE TABLE mobile_specs.lookup_network_bands (
    band_id SERIAL PRIMARY KEY,
    band_name VARCHAR(10) NOT NULL UNIQUE,
    network_type VARCHAR(5) NOT NULL,
    duplex_mode VARCHAR(5) NOT NULL,
    frequency_mhz INTEGER,
    frequency_category VARCHAR(20),
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_network_bands_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_network_bands
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_network_bands
COMMENT ON TABLE mobile_specs.lookup_network_bands IS 
'ENTITY: Registry of cellular frequency bands (4G LTE & 5G NR).
 EXAMPLES: "n78" (C-Band), "n28" (700MHz), "B3" (1800MHz).
 GOVERNANCE: RESTRICTED.
 - REGIONAL PRIORITY: Admin AI must treat "Used in India" bands as CRITICAL.
 - "n78": Primary high-speed 5G band for Airtel/Jio.
 - "n28" / "n5": Primary coverage bands for indoor signal.
 RELATIONSHIP: Many-to-Many via "phone_network_bands".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_network_bands.band_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_network_bands.band_name IS 
'DEFINITION: The standard technical name (e.g., "n78", "B40").
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "n" prefix = 5G New Radio.
 - "B" prefix = 4G LTE.';

COMMENT ON COLUMN mobile_specs.lookup_network_bands.network_type IS 
'DEFINITION: Generation (4G vs 5G).';

COMMENT ON COLUMN mobile_specs.lookup_network_bands.duplex_mode IS 
'DEFINITION: Transmission method (FDD vs TDD).';

COMMENT ON COLUMN mobile_specs.lookup_network_bands.frequency_mhz IS 
'DEFINITION: The center frequency of the band in Megahertz.
 EXAMPLE: 3500 (for n78), 700 (for n28).
 AI LOGIC: 
 - Use this to technically filter "Sub-6GHz" (< 6000) vs "mmWave" (> 24000).';

COMMENT ON COLUMN mobile_specs.lookup_network_bands.frequency_category IS 
'DEFINITION: Propagation characteristic category.
 VALUES: "Low-Band" (<1GHz), "Mid-Band" (1-6GHz), "mmWave" (>24GHz).
 AI LOGIC: 
 - Low-Band: Excellent wall penetration (Indoor Signal).
 - Mid-Band: The "Sweet Spot" for speed and coverage.
 - mmWave: Extreme speed, zero penetration.';

COMMENT ON COLUMN mobile_specs.lookup_network_bands.description IS 
'DEFINITION: Contextual details (e.g., "Primary 5G in India").';

INSERT INTO mobile_specs.lookup_network_bands (band_name, network_type, duplex_mode, frequency_mhz, frequency_category, description) VALUES

-- ========== 4G LTE FDD BANDS ==========
('B1', '4G', 'FDD', 2100, 'Mid-Band', 'LTE Band 1 - 2100 MHz (IMT)'),
('B2', '4G', 'FDD', 1900, 'Mid-Band', 'LTE Band 2 - 1900 MHz (PCS)'),
('B3', '4G', 'FDD', 1800, 'Mid-Band', 'LTE Band 3 - 1800 MHz (DCS) - Popular in India'),
('B4', '4G', 'FDD', 1700, 'Mid-Band', 'LTE Band 4 - 1700/2100 MHz (AWS-1)'),
('B5', '4G', 'FDD', 850, 'Low-Band', 'LTE Band 5 - 850 MHz (CLR) - Used in India'),
('B7', '4G', 'FDD', 2600, 'Mid-Band', 'LTE Band 7 - 2600 MHz'),
('B8', '4G', 'FDD', 900, 'Low-Band', 'LTE Band 8 - 900 MHz (GSM) - Used in India'),
('B12', '4G', 'FDD', 700, 'Low-Band', 'LTE Band 12 - 700 MHz (Lower A/B/C)'),
('B13', '4G', 'FDD', 700, 'Low-Band', 'LTE Band 13 - 700 MHz (Upper C)'),
('B14', '4G', 'FDD', 700, 'Low-Band', 'LTE Band 14 - 700 MHz (Upper D - Public Safety)'),
('B17', '4G', 'FDD', 700, 'Low-Band', 'LTE Band 17 - 700 MHz (Lower B/C)'),
('B18', '4G', 'FDD', 800, 'Low-Band', 'LTE Band 18 - 800 MHz (Lower)'),
('B19', '4G', 'FDD', 800, 'Low-Band', 'LTE Band 19 - 800 MHz (Upper)'),
('B20', '4G', 'FDD', 800, 'Low-Band', 'LTE Band 20 - 800 MHz (Digital Dividend)'),
('B25', '4G', 'FDD', 1900, 'Mid-Band', 'LTE Band 25 - 1900 MHz (Extended PCS)'),
('B26', '4G', 'FDD', 850, 'Low-Band', 'LTE Band 26 - 850 MHz (Extended CLR)'),
('B28', '4G', 'FDD', 700, 'Low-Band', 'LTE Band 28 - 700 MHz (APT)'),
('B29', '4G', 'FDD', 700, 'Low-Band', 'LTE Band 29 - 700 MHz (Lower D/E)'),
('B30', '4G', 'FDD', 2300, 'Mid-Band', 'LTE Band 30 - 2300 MHz (WCS)'),
('B32', '4G', 'FDD', 1500, 'Mid-Band', 'LTE Band 32 - 1500 MHz (L-Band SDL)'),
('B34', '4G', 'FDD', 2000, 'Mid-Band', 'LTE Band 34 - 2000 MHz'),
('B66', '4G', 'FDD', 1700, 'Mid-Band', 'LTE Band 66 - 1700/2100 MHz (AWS-3)'),
('B71', '4G', 'FDD', 600, 'Low-Band', 'LTE Band 71 - 600 MHz'),

-- ========== 4G LTE TDD BANDS ==========
('B38', '4G', 'TDD', 2600, 'Mid-Band', 'LTE Band 38 - 2600 MHz (TDD)'),
('B39', '4G', 'TDD', 1900, 'Mid-Band', 'LTE Band 39 - 1900 MHz (TDD)'),
('B40', '4G', 'TDD', 2300, 'Mid-Band', 'LTE Band 40 - 2300 MHz (TDD) - Primary in India'),
('B41', '4G', 'TDD', 2500, 'Mid-Band', 'LTE Band 41 - 2500 MHz (TDD) - Used in India'),
('B42', '4G', 'TDD', 3500, 'Mid-Band', 'LTE Band 42 - 3500 MHz (TDD)'),
('B43', '4G', 'TDD', 3700, 'Mid-Band', 'LTE Band 43 - 3700 MHz (TDD)'),
('B48', '4G', 'TDD', 3600, 'Mid-Band', 'LTE Band 48 - 3600 MHz (CBRS TDD)'),

-- ========== 5G NR FDD BANDS (Sub-6GHz) ==========
('n1', '5G', 'FDD', 2100, 'Mid-Band', '5G Band n1 - 2100 MHz - Used in India'),
('n2', '5G', 'FDD', 1900, 'Mid-Band', '5G Band n2 - 1900 MHz'),
('n3', '5G', 'FDD', 1800, 'Mid-Band', '5G Band n3 - 1800 MHz - Used in India'),
('n5', '5G', 'FDD', 850, 'Low-Band', '5G Band n5 - 850 MHz - Used by Jio India'),
('n7', '5G', 'FDD', 2600, 'Mid-Band', '5G Band n7 - 2600 MHz'),
('n8', '5G', 'FDD', 900, 'Low-Band', '5G Band n8 - 900 MHz - Used by Airtel India'),
('n12', '5G', 'FDD', 700, 'Low-Band', '5G Band n12 - 700 MHz'),
('n14', '5G', 'FDD', 700, 'Low-Band', '5G Band n14 - 700 MHz (Public Safety)'),
('n20', '5G', 'FDD', 800, 'Low-Band', '5G Band n20 - 800 MHz'),
('n25', '5G', 'FDD', 1900, 'Mid-Band', '5G Band n25 - 1900 MHz'),
('n26', '5G', 'FDD', 850, 'Low-Band', '5G Band n26 - 850 MHz'),
('n28', '5G', 'FDD', 700, 'Low-Band', '5G Band n28 - 700 MHz - Used by Jio India'),
('n29', '5G', 'FDD', 700, 'Low-Band', '5G Band n29 - 700 MHz (Lower)'),
('n30', '5G', 'FDD', 2300, 'Mid-Band', '5G Band n30 - 2300 MHz'),
('n32', '5G', 'FDD', 1500, 'Mid-Band', '5G Band n32 - 1500 MHz'),
('n34', '5G', 'FDD', 2000, 'Mid-Band', '5G Band n34 - 2000 MHz'),
('n66', '5G', 'FDD', 1700, 'Mid-Band', '5G Band n66 - 1700/2100 MHz (AWS)'),
('n70', '5G', 'FDD', 2000, 'Mid-Band', '5G Band n70 - 2000 MHz'),
('n71', '5G', 'FDD', 600, 'Low-Band', '5G Band n71 - 600 MHz'),

-- ========== 5G NR TDD BANDS (Sub-6GHz) ==========
('n38', '5G', 'TDD', 2600, 'Mid-Band', '5G Band n38 - 2600 MHz (TDD)'),
('n40', '5G', 'TDD', 2300, 'Mid-Band', '5G Band n40 - 2300 MHz (TDD)'),
('n41', '5G', 'TDD', 2500, 'Mid-Band', '5G Band n41 - 2500 MHz (TDD) - Used in India'),
('n48', '5G', 'TDD', 3600, 'Mid-Band', '5G Band n48 - 3600 MHz (CBRS)'),
('n75', '5G', 'TDD', 1500, 'Mid-Band', '5G Band n75 - 1500 MHz'),
('n77', '5G', 'TDD', 3700, 'Mid-Band', '5G Band n77 - 3300-4200 MHz (C-Band) - Used in India'),
('n78', '5G', 'TDD', 3500, 'Mid-Band', '5G Band n78 - 3500 MHz (C-Band) - Primary 5G in India'),
('n79', '5G', 'TDD', 4700, 'Mid-Band', '5G Band n79 - 4400-5000 MHz'),

-- ========== 5G mmWave BANDS (FR2 - High-Band) ==========
('n257', '5G', 'TDD', 28000, 'mmWave', '5G Band n257 - 26.5-29.5 GHz (mmWave)'),
('n258', '5G', 'TDD', 26000, 'mmWave', '5G Band n258 - 24.25-27.5 GHz (26 GHz) - Auctioned in India'),
('n260', '5G', 'TDD', 39000, 'mmWave', '5G Band n260 - 37-40 GHz (mmWave)'),
('n261', '5G', 'TDD', 28000, 'mmWave', '5G Band n261 - 27.5-28.35 GHz (mmWave)')
ON CONFLICT (band_name) DO NOTHING;

-- Indexes
CREATE INDEX idx_network_bands_type ON mobile_specs.lookup_network_bands(network_type);
CREATE INDEX idx_network_bands_duplex ON mobile_specs.lookup_network_bands(duplex_mode);
CREATE INDEX idx_network_bands_category ON mobile_specs.lookup_network_bands(frequency_category);

-- Step 13.3: MAIN NETWORK TABLE

CREATE TABLE mobile_specs.network (
    network_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL UNIQUE,
    
    -- SIM Configuration
    number_of_sims SMALLINT,
    esim_support BOOLEAN DEFAULT FALSE,
    sim_config_id INTEGER,
    sim_tray_position VARCHAR(50),
    
    -- Legacy Networks (stored as text - standardized)
    bands_2g TEXT DEFAULT 'GSM: B2/B3/B5/B8',
    bands_3g TEXT DEFAULT 'UMTS/WCDMA: B1/B2/B4/B5/B8',
    
    -- VoLTE, VoNR and VoWiFi
    volte BOOLEAN DEFAULT TRUE,
    vo5g BOOLEAN DEFAULT FALSE,
    vowifi BOOLEAN DEFAULT FALSE,
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_network_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_network_sim_config 
        FOREIGN KEY (sim_config_id) 
        REFERENCES mobile_specs.lookup_sim_configurations(sim_config_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    -- Constraints
    CONSTRAINT chk_number_of_sims CHECK (number_of_sims >= 0 AND number_of_sims <= 5)
);

-- Trigger
CREATE TRIGGER set_network_timestamp
    BEFORE UPDATE ON mobile_specs.network
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.network
COMMENT ON TABLE mobile_specs.network IS 
'ENTITY: The central hub for SIM hardware, legacy radio (2G/3G), and calling features.
 RELATIONSHIP: One-to-One with mobile_specs.phones.
 GOVERNANCE: RESTRICTED.
 - SCOPE: Stores 2G/3G as standardized text. 4G/5G bands are stored in the junction table.
 - CRITICAL: This table defines "Call Quality" features (VoLTE, VoNR) and basic SIM layouts.
 SAFETY: Deletion Cascades on Phone deletion.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.network.network_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.network.model_id IS 
'DEFINITION: Foreign Key linking to the parent phone.
 CONSTRAINTS: Unique (1:1 Relationship).';

-- SIM HARDWARE
COMMENT ON COLUMN mobile_specs.network.number_of_sims IS 
'DEFINITION: Total count of active lines supported (Physical + eSIM profiles active).
 AI LOGIC: Usually 2. If 1, likely a carrier-locked or very old unit.';

COMMENT ON COLUMN mobile_specs.network.esim_support IS 
'DEFINITION: Explicit boolean flag for eSIM capability.
 AI LOGIC: 
 - FAST FILTER: Use this column for "Show me phones with eSIM" queries.
 - If TRUE, check "sim_config_id" for the specific combination (e.g., Nano+eSIM vs Dual eSIM).';

COMMENT ON COLUMN mobile_specs.network.sim_config_id IS 
'DEFINITION: FK to the specific slot configuration (Hybrid vs Dedicated).
 AI LOGIC: 
 - "Hybrid SIM": CRITICAL WARNING. Users hate finding out they cannot use 2 SIMs + SD Card.
 - Use this to explain *how* the SIMs fit.';

COMMENT ON COLUMN mobile_specs.network.sim_tray_position IS 
'DEFINITION: Physical location of the tray (Top, Bottom, Side).';

-- LEGACY BANDS
COMMENT ON COLUMN mobile_specs.network.bands_2g IS 
'DEFINITION: Text list of GSM bands.
 AI LOGIC: Legacy fallback. Almost universally standard.';

COMMENT ON COLUMN mobile_specs.network.bands_3g IS 
'DEFINITION: Text list of WCDMA/UMTS bands.';

-- CALLING FEATURES
COMMENT ON COLUMN mobile_specs.network.volte IS 
'DEFINITION: Voice over LTE.
 AI LOGIC: Mandatory for modern networks (Jio). Assumed TRUE for practically all new phones.';

COMMENT ON COLUMN mobile_specs.network.vo5g IS 
'DEFINITION: Voice over New Radio (VoNR).
 AI LOGIC: 
 - "True 5G Calling": Allows calls to stay on 5G without dropping to 4G.
 - Key feature for future-proofing.';

COMMENT ON COLUMN mobile_specs.network.vowifi IS 
'DEFINITION: Voice over Wi-Fi (Wi-Fi Calling).
 AI LOGIC: Critical for users with poor indoor cell reception.';

-- Indexes
CREATE INDEX idx_network_sim_config ON mobile_specs.network(sim_config_id);
CREATE INDEX idx_network_volte ON mobile_specs.network(volte);
CREATE INDEX idx_network_vo5g ON mobile_specs.network(vo5g);
CREATE INDEX idx_network_vowifi ON mobile_specs.network(vowifi);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('network', 'lookup_sim_configurations', 'lookup_network_bands', 'phone_network_bands')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;

-- Step 13.4: JUNCTION TABLES: PHONE TO NETWORK BANDS, and cellular features

CREATE TABLE mobile_specs.phone_network_bands (
    model_id INTEGER NOT NULL,
    band_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, band_id),
    
    CONSTRAINT fk_phone_band_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_band_band 
        FOREIGN KEY (band_id) 
        REFERENCES mobile_specs.lookup_network_bands(band_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_network_bands_timestamp
    BEFORE UPDATE ON mobile_specs.phone_network_bands
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_network_bands
COMMENT ON TABLE mobile_specs.phone_network_bands IS 
'ENTITY: Junction table linking phones to specific cellular frequencies (Bands).
 RELATIONSHIP: Many-to-Many (One Phone <-> Many Bands).
 EXAMPLES: Linking "iPhone 16" to "n78", "n28", "n5".
 GOVERNANCE: SAFE.
 - Admin AI uses this to map the *exact* frequency support.
 - CRITICAL LOGIC: 
   - To confirm "Jio 5G Support", the phone SHOULD map to bands "n28", "n78", and "n5".
   - To confirm "Airtel 5G Support", the phone SHOULD map to "n8" and "n78".
   - Absence of any one band may result in partial coverage or degraded experience.
   - Use this table to filter out "Global Units" that might lack Indian bands.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_network_bands.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.
 AI LOGIC: Parent container for the radio capabilities.';

COMMENT ON COLUMN mobile_specs.phone_network_bands.band_id IS 
'DEFINITION: Foreign Key to the specific frequency band.
 AI LOGIC: 
 - Filter here for "n78" (Speed) or "n28" (Coverage).
 - If a user asks "Does it have 12 5G bands?", count the rows here for that model_id where network_type = ''5G''.';

CREATE INDEX idx_phone_bands_band ON mobile_specs.phone_network_bands(band_id);


CREATE TABLE mobile_specs.phone_cellular_features (
    model_id INTEGER NOT NULL,
    feature_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,

    PRIMARY KEY (model_id, feature_id),

    CONSTRAINT fk_pcf_phone
        FOREIGN KEY (model_id)
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE,

    CONSTRAINT fk_pcf_feature
        FOREIGN KEY (feature_id)
        REFERENCES mobile_specs.lookup_cellular_features(feature_id)
        ON DELETE RESTRICT
);

-- Trigger
CREATE TRIGGER set_phone_cellular_features_timestamp
    BEFORE UPDATE ON mobile_specs.phone_cellular_features
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_cellular_features
COMMENT ON TABLE mobile_specs.phone_cellular_features IS 
'ENTITY: Junction table linking phones to specific modem technologies and operation modes.
 RELATIONSHIP: Many-to-Many.
 EXAMPLES: Linking a phone to "5G SA", "Carrier Aggregation", "4x4 MIMO".
 GOVERNANCE: SAFE.
 - Admin AI uses this to list *functional* network capabilities.
 - LOGIC: 
   - Presence of "5G SA" confirms the phone can use Standalone 5G networks (critical for Jio).
   - Presence of "Carrier Aggregation" implies better average speeds in congested areas.
 - NOTE: This table describes modem/network capabilities, not physical antenna count or band availability.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_cellular_features.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.
 AI LOGIC: Parent container for the modem feature suite.';

COMMENT ON COLUMN mobile_specs.phone_cellular_features.feature_id IS 
'DEFINITION: Foreign Key to the cellular feature definition.
 AI LOGIC: 
 - Filter here for "Satellite Emergency Messaging" (Safety queries).
 - Filter here for "Dual 5G Standby" (Travel/Business queries).';

CREATE INDEX idx_phone_cellular_features_feature ON mobile_specs.phone_cellular_features(feature_id);


-- Step 14: Camera Overview
-- Step 14.1: LOOKUP TABLES FOR CAMERA OVERVIEW

-- Rear Camera Setup Lookup
CREATE TABLE mobile_specs.lookup_rear_camera_setup (
    rear_setup_id SERIAL PRIMARY KEY,
    setup_name VARCHAR(20) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_rear_camera_setup_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_rear_camera_setup
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_rear_camera_setup
COMMENT ON TABLE mobile_specs.lookup_rear_camera_setup IS 
'ENTITY: Registry of the *physical number* of rear camera modules.
 EXAMPLES: "Triple", "Quad", "Single".
 GOVERNANCE: RESTRICTED.
 - AI WARNING: "More cameras" does not mean "Better quality". A single Pixel camera beats a "Quad" budget setup.
 - USAGE: Use this for basic categorization ("Show me phones with 3 cameras"), but rely on sensor details for quality assessment.
 RELATIONSHIP: Referenced by mobile_specs.camera_main (rear_setup_id).
 SCOPE: This represents the count of rear modules, not their sensor size, megapixels, or lens type.’;

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_rear_camera_setup.rear_setup_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_rear_camera_setup.setup_name IS 
'DEFINITION: The count descriptor.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Triple": The modern standard for Flagships (Main + Ultra-Wide + Telephoto).
 - "Quad": Often found in "Ultra" models (adding Periscope Zoom) OR budget phones (adding useless "depth" sensors).
 - "Dual": Standard for base models (e.g., iPhone 15/16).';

COMMENT ON COLUMN mobile_specs.lookup_rear_camera_setup.description IS 
'DEFINITION: Technical explanation.';

INSERT INTO mobile_specs.lookup_rear_camera_setup (setup_name, description) VALUES
('Single', 'Single rear camera'),
('Dual', 'Dual rear camera setup'),
('Triple', 'Triple rear camera setup'),
('Quad', 'Quad rear camera setup'),
('Penta', 'Penta (5) rear camera setup'),
('Hexa', 'Hexa (6) rear camera setup')
ON CONFLICT (setup_name) DO NOTHING;

-- Rear Camera Island Shape Lookup
CREATE TABLE mobile_specs.lookup_rear_camera_island_shape (
    island_shape_id SERIAL PRIMARY KEY,
    shape_name VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_rear_camera_island_shape_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_rear_camera_island_shape
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_rear_camera_island_shape
COMMENT ON TABLE mobile_specs.lookup_rear_camera_island_shape IS 
'ENTITY: Registry of the physical aesthetic design of the rear camera housing.
 EXAMPLES: "Circular" (Vivo X100), "Horizontal Strip" (Pixel), "Individual Lenses" (Samsung S-Series).
 GOVERNANCE: RESTRICTED.
 - USAGE: Purely aesthetic/descriptive. 
 - LOGIC: Use this to answer queries like "Which phone has the big round camera bump?" or "Find the phone that looks like a Pixel".
 - SCOPE: This does NOT indicate camera count, sensor size, or photographic capability.’;

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_rear_camera_island_shape.island_shape_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_rear_camera_island_shape.shape_name IS 
'DEFINITION: The descriptive shape name.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Individual Lenses": The "Floating Camera" design (No island). Iconic to modern Samsung Galaxy S series.
 - "Circular": Often signifies "Camera-Centric Flagship" (e.g., OnePlus 12, Vivo X-Series, Xiaomi Ultra).
 - "Horizontal Strip": The "Visor" look. Iconic to Google Pixel.
 - "Square": Common on budget phones or older iPhones.';

COMMENT ON COLUMN mobile_specs.lookup_rear_camera_island_shape.description IS 
'DEFINITION: Technical description of the layout.';

INSERT INTO mobile_specs.lookup_rear_camera_island_shape (shape_name, description) VALUES
('Circular', 'Circular camera island'),
('Square', 'Square camera module'),
('Rectangular', 'Rectangular camera module'),
('Rounded Square', 'Square with rounded corners'),
('Vertical Strip', 'Vertical strip design'),
('Horizontal Strip', 'Horizontal strip design'),
('Triangle', 'Triangular camera module'),
('Oval', 'Oval-shaped camera module'),
('Deco Design', 'Decorative/unique camera design'),
('Flush Mount', 'Cameras flush with back panel'),
('Individual Lenses', 'Separate individual camera bumps')
ON CONFLICT (shape_name) DO NOTHING;

-- Rear Camera Island Position Lookup
CREATE TABLE mobile_specs.lookup_rear_camera_island_position (
    island_position_id SERIAL PRIMARY KEY,
    position_name VARCHAR(30) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_rear_camera_island_position_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_rear_camera_island_position
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_rear_camera_island_position
COMMENT ON TABLE mobile_specs.lookup_rear_camera_island_position IS 
'ENTITY: Registry of the physical placement of the rear camera module on the back panel.
 EXAMPLES: "Top Left" (iPhone/Samsung), "Top Center" (OnePlus/Vivo), "Center".
 GOVERNANCE: RESTRICTED.
 - USAGE: Purely aesthetic. Helps users identify a phone they saw but dont know the name of.
 - RELATIONSHIP: Referenced by mobile_specs.camera_main (island_position_id).
 - SCOPE: Placement has no correlation with camera performance or sensor quality.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_rear_camera_island_position.island_position_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_rear_camera_island_position.position_name IS 
'DEFINITION: The standardized location descriptor.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Top Left": The industry standard (iPhone, Samsung, Pixel 9). Most common.
 - "Top Center": Often indicates a "Circular" flagship design (OnePlus, Vivo, Xiaomi Ultra).
 - "Center": Rare/Retro (e.g., Nothing Phone, old Nokias).';

COMMENT ON COLUMN mobile_specs.lookup_rear_camera_island_position.description IS 
'DEFINITION: Technical description of the placement.';

INSERT INTO mobile_specs.lookup_rear_camera_island_position (position_name, description) VALUES
('Top Left', 'Camera module at top left corner'),
('Top Center', 'Camera module at top center'),
('Top Right', 'Camera module at top right corner'),
('Center', 'Camera module at center of back'),
('Center Left', 'Camera module at center left'),
('Center Right', 'Camera module at center right')
ON CONFLICT (position_name) DO NOTHING;

-- Front Camera Setup Lookup
CREATE TABLE mobile_specs.lookup_front_camera_setup (
    front_setup_id SERIAL PRIMARY KEY,
    setup_name VARCHAR(20) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_front_camera_setup_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_front_camera_setup
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_front_camera_setup
COMMENT ON TABLE mobile_specs.lookup_front_camera_setup IS 
'ENTITY: Registry of the *physical number* of front-facing cameras.
 EXAMPLES: "Single", "Dual".
 GOVERNANCE: RESTRICTED.
 - USAGE: Use this to quickly identify "Selfie-Centric" phones (which often use Dual setups for Ultra-Wide group selfies).
 - RELATIONSHIP: Referenced by mobile_specs.camera_main (front_setup_id).
 - AI WARNING: More front cameras do not imply better selfie quality. Sensor size and autofocus matter more.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_front_camera_setup.front_setup_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_front_camera_setup.setup_name IS 
'DEFINITION: The count descriptor.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Single": The absolute industry standard (iPhone, Samsung S-Series).
 - "Dual": Niche. Often found on "Vlogging" phones to provide a dedicated Ultra-Wide angle for group shots.
 - "No Front Camera": Extremely rare (historical/conceptual devices).';

COMMENT ON COLUMN mobile_specs.lookup_front_camera_setup.description IS 
'DEFINITION: Technical explanation.';

INSERT INTO mobile_specs.lookup_front_camera_setup (setup_name, description) VALUES
('Single', 'Single front camera'),
('Dual', 'Dual front camera setup'),
('Triple', 'Triple front camera setup'),
('No Front Camera', 'No front-facing camera')
ON CONFLICT (setup_name) DO NOTHING;

-- Front Camera Shape Lookup
CREATE TABLE mobile_specs.lookup_front_camera_shape (
    camera_shape_id SERIAL PRIMARY KEY,
    shape_name VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_front_camera_shape_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_front_camera_shape
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_front_camera_shape
COMMENT ON TABLE mobile_specs.lookup_front_camera_shape IS 
'ENTITY: Registry of the physical cutout or mechanism for the front camera.
 EXAMPLES: "Punch-hole", "Dynamic Island", "Waterdrop Notch".
 GOVERNANCE: RESTRICTED.
 - USAGE: Use this to filter phones based on screen aesthetics.
 - LOGIC: Answers queries like "Show me phones without a notch" or "Phones with the pill shape cutout".
 - RELATIONSHIP: Referenced by mobile_specs.camera_main (front_shape_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_front_camera_shape.camera_shape_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_front_camera_shape.shape_name IS 
'DEFINITION: The descriptive name of the screen intrusion.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Dynamic Island": Apple specific (iPhone 14 Pro+). High visual recognition.
 - "Punch-hole": The modern standard for Android. "Center Punch-hole" is most premium; "Corner" is dated.
 - "Waterdrop Notch": Indicates Budget/Entry-level Android devices.
 - "Under-display Camera": Niche (RedMagic/Samsung Fold). "Hidden camera" queries go here.';

COMMENT ON COLUMN mobile_specs.lookup_front_camera_shape.description IS 
'DEFINITION: Technical description of the cutout style.';

INSERT INTO mobile_specs.lookup_front_camera_shape (shape_name, description) VALUES
('Punch-hole', 'Punch-hole cutout in display'),
('Waterdrop Notch', 'Waterdrop/teardrop notch'),
('Wide Notch', 'Wide notch (iPhone X style)'),
('Dynamic Island', 'Apple Dynamic Island design'),
('Under-display Camera', 'Camera hidden under display'),
('Pop-up Camera', 'Motorized pop-up camera'),
('Slider', 'Sliding mechanism for camera'),
('Flip Camera', 'Flip/rotating camera mechanism'),
('Notchless', 'No notch, camera in bezel'),
('Dual Punch-hole', 'Two punch-hole cutouts')
ON CONFLICT (shape_name) DO NOTHING;

-- Front Camera Position Lookup
CREATE TABLE mobile_specs.lookup_front_camera_position (
    camera_position_id SERIAL PRIMARY KEY,
    position_name VARCHAR(30) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_front_camera_position_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_front_camera_position
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_front_camera_position
COMMENT ON TABLE mobile_specs.lookup_front_camera_position IS 
'ENTITY: Registry of the horizontal alignment of the front camera cutout.
 EXAMPLES: "Center", "Left".
 GOVERNANCE: RESTRICTED.
 - USAGE: Use this to filter for modern vs dated designs.
 - RELATIONSHIP: Referenced by mobile_specs.camera_main (front_position_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_front_camera_position.camera_position_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_front_camera_position.position_name IS 
'DEFINITION: The location descriptor.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Center": The modern industry standard for almost all phones (Punch-hole or Notch).
 - "Left": Indicates an older design trend (circa 2020-2021) or current budget phones.
 - "Top Bezel": Rare/Retro (Sony Xperia, old Gaming phones).';

COMMENT ON COLUMN mobile_specs.lookup_front_camera_position.description IS 
'DEFINITION: Technical description of the placement.';

INSERT INTO mobile_specs.lookup_front_camera_position (position_name, description) VALUES
('Center', 'Centered at top of display'),
('Left', 'Left side of display'),
('Right', 'Right side of display'),
('Top Bezel', 'In top bezel above display')
ON CONFLICT (position_name) DO NOTHING;

-- Flash Types Lookup
CREATE TABLE mobile_specs.lookup_flash_types (
    flash_id SERIAL PRIMARY KEY,
    flash_type VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_flash_types_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_flash_types
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_flash_types
COMMENT ON TABLE mobile_specs.lookup_flash_types IS 
'ENTITY: Registry of the hardware technology used for the rear camera strobe.
 EXAMPLES: "Dual-tone LED", "Ring Flash", "Quad LED".
 GOVERNANCE: RESTRICTED.
 - USAGE: Use this to distinguish basic "Torches" from photographic lighting tools.
 - RELATIONSHIP: Referenced by mobile_specs.camera_main (flash_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_flash_types.flash_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_flash_types.flash_type IS 
'DEFINITION: The descriptive name of the lighting unit.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Dual-tone LED": The minimum standard for decent photography (mixes Warm + Cool light for natural skin tones).
 - "Quad LED" / "True Tone": Apple/Flagship standard. Brighter and more color-accurate.
 - "Ring Flash": Specific feature (e.g., Vivo Aura Light). Excellent for "Portrait" or "Macro" lighting queries.
 - "Xenon": Obsolete artifact. Do not assign to modern phones.';

COMMENT ON COLUMN mobile_specs.lookup_flash_types.description IS 
'DEFINITION: Technical explanation of the lighting technology.';

INSERT INTO mobile_specs.lookup_flash_types (flash_type, description) VALUES
('Single LED', 'Single LED flash'),
('Dual LED', 'Dual LED flash'),
('Dual-tone LED', 'Dual-tone (warm + cool) LED flash'),
('Quad LED', 'Quad LED flash (True Tone)'),
('Ring Flash', 'Ring-shaped LED flash'),
('Adaptive Flash', 'Adaptive/smart flash system'),
('Xenon Flash', 'Xenon flash (rare in modern phones)'),
('No Flash', 'No rear flash')
ON CONFLICT (flash_type) DO NOTHING;

-- Step 14.2 MAIN CAMERA OVERVIEW TABLE

CREATE TABLE mobile_specs.camera_overview (
    camera_overview_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL UNIQUE,
    
    -- Rear Camera Configuration (FKs to lookups)
    rear_camera_setup_id INTEGER,
    rear_camera_island_shape_id INTEGER,
    rear_camera_island_position_id INTEGER,
    
    -- Front Camera Configuration (FKs to lookups)
    front_camera_setup_id INTEGER,
    front_camera_shape_id INTEGER,
    front_camera_position_id INTEGER,
    
    -- Flash (FK to lookup)
    flash_id INTEGER,
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_camera_overview_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_camera_rear_setup 
        FOREIGN KEY (rear_camera_setup_id) 
        REFERENCES mobile_specs.lookup_rear_camera_setup(rear_setup_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_camera_island_shape 
        FOREIGN KEY (rear_camera_island_shape_id) 
        REFERENCES mobile_specs.lookup_rear_camera_island_shape(island_shape_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_camera_island_position 
        FOREIGN KEY (rear_camera_island_position_id) 
        REFERENCES mobile_specs.lookup_rear_camera_island_position(island_position_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_camera_front_setup 
        FOREIGN KEY (front_camera_setup_id) 
        REFERENCES mobile_specs.lookup_front_camera_setup(front_setup_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_camera_front_shape 
        FOREIGN KEY (front_camera_shape_id) 
        REFERENCES mobile_specs.lookup_front_camera_shape(camera_shape_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_camera_front_position 
        FOREIGN KEY (front_camera_position_id) 
        REFERENCES mobile_specs.lookup_front_camera_position(camera_position_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_camera_flash 
        FOREIGN KEY (flash_id) 
        REFERENCES mobile_specs.lookup_flash_types(flash_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_camera_overview_timestamp
    BEFORE UPDATE ON mobile_specs.camera_overview
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.camera_overview
COMMENT ON TABLE mobile_specs.camera_overview IS 
'ENTITY: The high-level structural and aesthetic summary of the camera system.
 RELATIONSHIP: One-to-One with mobile_specs.phones.
 GOVERNANCE: SAFE.
 - SCOPE: This table defines "What it looks like" and "How many cameras it has". 
 - LIMITATION: It does NOT contain Megapixels or Sensor data (that belongs in the detailed "camera_sensors" table).
 - USAGE: Use this for visual filtering (e.g., "Show me phones with a Punch-hole display and Triple cameras").';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.camera_overview.camera_overview_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.camera_overview.model_id IS 
'DEFINITION: Foreign Key linking to the parent phone.
 CONSTRAINTS: Unique (1:1 Relationship).';

-- REAR CONFIGURATION
COMMENT ON COLUMN mobile_specs.camera_overview.rear_camera_setup_id IS 
'DEFINITION: FK to the Camera Count (e.g., Triple, Quad).
 AI LOGIC: Basic filter for "How many cameras?".';

COMMENT ON COLUMN mobile_specs.camera_overview.rear_camera_island_shape_id IS 
'DEFINITION: FK to the Module Shape (e.g., Circular, Square).
 AI LOGIC: Critical for visual identification queries ("The phone with the big round camera").';

COMMENT ON COLUMN mobile_specs.camera_overview.rear_camera_island_position_id IS 
'DEFINITION: FK to the Module Placement (e.g., Top Left, Center).';

-- FRONT CONFIGURATION
COMMENT ON COLUMN mobile_specs.camera_overview.front_camera_setup_id IS 
'DEFINITION: FK to the Front Camera Count (e.g., Single, Dual).
 AI LOGIC: "Dual" usually implies a dedicated Ultra-Wide selfie lens (e.g., Pixel 3, Vlogging phones).';

COMMENT ON COLUMN mobile_specs.camera_overview.front_camera_shape_id IS 
'DEFINITION: FK to the Screen Cutout Style (e.g., Punch-hole, Dynamic Island).
 AI LOGIC: Highly personal preference factor. Use this to filter out "Notch" phones for picky users.';

COMMENT ON COLUMN mobile_specs.camera_overview.front_camera_position_id IS 
'DEFINITION: FK to the Cutout Alignment (e.g., Center, Left).';

-- FLASH
COMMENT ON COLUMN mobile_specs.camera_overview.flash_id IS 
'DEFINITION: FK to the Flash Technology.
 AI LOGIC: "Ring Flash" or "Quad LED" implies a focus on portrait/night photography.';

-- Indexes
CREATE INDEX idx_camera_rear_setup ON mobile_specs.camera_overview(rear_camera_setup_id);
CREATE INDEX idx_camera_front_setup ON mobile_specs.camera_overview(front_camera_setup_id);
CREATE INDEX idx_camera_flash ON mobile_specs.camera_overview(flash_id);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('camera_overview', 'lookup_rear_camera_setup', 'lookup_rear_camera_island_shape',
                     'lookup_rear_camera_island_position', 'lookup_front_camera_setup', 
                     'lookup_front_camera_shape', 'lookup_front_camera_position', 'lookup_flash_types')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;


-- Step 15: Lens specs table
-- Step 15.1 LOOKUP TABLES FOR CAMERA LENS SPECS

-- Lens Types Lookup
CREATE TABLE mobile_specs.lookup_lens_types (
    lens_type_id SERIAL PRIMARY KEY,
    lens_type VARCHAR(30) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_lens_types_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_lens_types
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_lens_types
COMMENT ON TABLE mobile_specs.lookup_lens_types IS 
'ENTITY: Registry of the *physical optical classification* of camera lenses.
 EXAMPLES: "Main", "Periscope", "Ultra-wide".
 GOVERNANCE: RESTRICTED.
 - RULE 1: Classify by PHYSICAL OPTICS, not usage. 
   - A 50MP Ultra-wide that takes macro shots is still an "Ultra-wide" lens.
   - A 2MP dedicated low-quality close-up lens is a "Macro" lens.
 - RULE 2: "Main" is always the sensor with the highest quality logic (usually 1x / 23-26mm).
 - RELATIONSHIP: Referenced by mobile_specs.camera_sensors (lens_type_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_lens_types.lens_type_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_lens_types.lens_type IS 
'DEFINITION: The primary optical role.
 VALUES:
 - "Main": The primary wide shooter. Default for 99% of photos.
 - "Ultra-wide": Lenses with Field of View > 100 degrees (0.5x, 0.6x).
 - "Telephoto": Standard zoom lenses (2x, 3x) with traditional optics.
 - "Periscope": High-range zoom (5x, 10x) using folded optics (rectangular prism). 
   *AI TIP: Periscope is a "Flagship" indicator.*
 - "Macro": Dedicated, usually low-quality (2MP/5MP) close-focus lenses found on budget phones.
 - "Depth": Auxiliary sensors (TOF, Monochrome) used only for bokeh calculations.
 - "Front": The selfie shooter.';

COMMENT ON COLUMN mobile_specs.lookup_lens_types.description IS 
'DEFINITION: Technical description of the optical function.';

INSERT INTO mobile_specs.lookup_lens_types (lens_type, description) VALUES
('Main', 'Primary/Main camera lens'),
('Ultra-wide', 'Ultra-wide angle lens'),
('Telephoto', 'Telephoto zoom lens'),
('Periscope', 'Periscope telephoto lens'),
('Macro', 'Macro lens for close-up shots'),
('Depth', 'Depth sensor for portrait mode'),
('Front', 'Front-facing selfie camera')
ON CONFLICT (lens_type) DO NOTHING;

-- Autofocus Types Lookup
CREATE TABLE mobile_specs.lookup_autofocus_types (
    autofocus_id SERIAL PRIMARY KEY,
    autofocus_type VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_autofocus_types_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_autofocus_types
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_autofocus_types
COMMENT ON TABLE mobile_specs.lookup_autofocus_types IS 
'ENTITY: Registry of the focusing technologies used by camera sensors.
 EXAMPLES: "Dual Pixel PDAF", "Laser AF", "Fixed Focus".
 GOVERNANCE: RESTRICTED.
 - USAGE: Use this to judge "Focus Speed" and "Low Light Focus" capabilities.
 - HIERARCHY (Worst to Best): Fixed Focus -> Contrast AF -> PDAF -> Dual Pixel PDAF -> Omni-directional/Laser AF.
 - RELATIONSHIP: Referenced by mobile_specs.camera_sensors (autofocus_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_autofocus_types.autofocus_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_autofocus_types.autofocus_type IS 
'DEFINITION: The technical marketing name of the AF system.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Fixed Focus": Standard for Ultra-wide and low-end Selfie cameras. No macro capability.
 - "Dual Pixel PDAF": The Gold Standard for Main cameras (Samsung S-series/Pixel). Extremely fast.
 - "Laser AF": Auxiliary system used in flagships to assist focus in pitch black darkness.
 - "All-Pixel Focus": Brand-specific term (e.g., OmniVision/Sony) synonymous with high-end PDAF.';

COMMENT ON COLUMN mobile_specs.lookup_autofocus_types.description IS 
'DEFINITION: Technical explanation of the focusing mechanism.';

INSERT INTO mobile_specs.lookup_autofocus_types (autofocus_type, description) VALUES
('PDAF', 'Phase Detection Auto Focus'),
('Dual Pixel PDAF', 'Dual Pixel Phase Detection AF'),
('Multi-directional PDAF', 'Multi-directional Phase Detection AF'),
('Omni-directional PDAF', 'Omni-directional Phase Detection AF'),
('Laser AF', 'Laser Auto Focus'),
('Contrast AF', 'Contrast Detection Auto Focus'),
('Hybrid AF', 'Hybrid Auto Focus (PDAF + Contrast)'),
('ToF 3D', 'Time of Flight 3D Auto Focus'),
('Super PDAF', 'Advanced Super PDAF system'),
('All-Pixel Focus', 'All-pixel focusing system'),
('Fixed Focus', 'Fixed focus (no autofocus)'),
('Manual Focus', 'Manual focus only')
ON CONFLICT (autofocus_type) DO NOTHING;

-- Image Stabilization Types Lookup
CREATE TABLE mobile_specs.lookup_stabilization_types (
    stabilization_id SERIAL PRIMARY KEY,
    stabilization_type VARCHAR(30) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_stabilization_types_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_stabilization_types
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_stabilization_types
COMMENT ON TABLE mobile_specs.lookup_stabilization_types IS 
'ENTITY: Registry of hardware and software technologies used to reduce camera shake.
 EXAMPLES: "OIS", "Gimbal OIS", "EIS".
 GOVERNANCE: RESTRICTED.
 - CRITICAL HIERARCHY (Best to Worst): Gimbal OIS > Sensor-shift OIS > Standard OIS > EIS > None.
 - USAGE: 
   - "OIS" is mandatory for good "Night Mode" photos (allows longer exposure).
   - "Gimbal/Action Mode" is the target for "Video Recording" queries.
 - RELATIONSHIP: Referenced by mobile_specs.camera_sensors (stabilization_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_stabilization_types.stabilization_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_stabilization_types.stabilization_type IS 
'DEFINITION: The technical marketing name.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "OIS" (Optical): Moves the LENS. The standard for mid-range+ phones. Essential for low light.
 - "Sensor-shift OIS": Moves the SENSOR. Found in iPhones/high-end flagships. Superior stability.
 - "Gimbal OIS": Moves the ENTIRE MODULE. Rare (Vivo X-series, Asus Zenfone). The ultimate for video.
 - "EIS" (Electronic): Software cropping. Good for video, useless for low-light photos.
 - "Action Mode" / "Super Steady": Usually aggressive EIS applied to Ultra-wide lenses.';

COMMENT ON COLUMN mobile_specs.lookup_stabilization_types.description IS 
'DEFINITION: Technical explanation of the stabilization mechanics.';

INSERT INTO mobile_specs.lookup_stabilization_types (stabilization_type, description) VALUES
('OIS', 'Optical Image Stabilization (hardware)'),
('EIS', 'Electronic Image Stabilization (software)'),
('Sensor-shift OIS', 'Sensor-shift Optical Image Stabilization'),
('Gimbal OIS', 'Gimbal-style Optical Image Stabilization'),
('Super Steady', 'Super Steady video stabilization'),
('Action Mode', 'Action mode stabilization'),
('No Stabilization', 'No image stabilization')
ON CONFLICT (stabilization_type) DO NOTHING;

-- Step 15.2 MAIN CAMERA LENS SPECS TABLE

CREATE TABLE mobile_specs.camera_lens_specs (
    lens_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL,
    
    -- Lens Type (FK to lookup)
    lens_type_id INTEGER,
    
    -- Sensor Information
    sensor_model VARCHAR(100),  -- "Sony IMX989", "Samsung ISOCELL GN3"
    sensor_type VARCHAR(100),   -- "CMOS", "BSI CMOS", "Stacked CMOS"
    
    -- Resolution
    megapixels DECIMAL(4,1),  -- 200.0 MP, 50.0 MP, 12.0 MP
    
    -- Sensor Size (Dual columns for UI and sorting)
    sensor_size_denominator DECIMAL(5,2),  -- 1.33, 1.56 (for UI display as "1/1.33")
    sensor_size_decimal DECIMAL(6,4),      -- 0.7518, 0.6410 (for sorting - bigger sensor)
    
    -- Pixel Specifications
    pixel_size DECIMAL(3,2),  -- in micrometers (μm) e.g., 2.40, 1.22
    
    -- Aperture
    aperture DECIMAL(3,1),  -- f/1.8 = 1.8, f/2.4 = 2.4 (lower is better)
    
    -- Focal Length and Field of View
    focal_length SMALLINT,  -- in mm (24, 50, 200)
    fov SMALLINT,  -- Field of View in degrees (120, 85, 23)
    
    -- Zoom Capabilities
    digital_zoom_capacity DECIMAL(4,1),  -- 100x, 200x
    optical_zoom_capacity DECIMAL(4,1),  -- 3x, 5x, 10x (for telephoto/periscope)
    
    -- Autofocus (FK to lookup)
    autofocus_type_id INTEGER,

    is_macro_capable BOOLEAN DEFAULT FALSE,
    
    -- Lens-specific Features
    lens_features TEXT,  -- "Quad Pixel Binning, Telemacro mode, Zeiss T* coating"
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_lens_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_lens_type 
        FOREIGN KEY (lens_type_id) 
        REFERENCES mobile_specs.lookup_lens_types(lens_type_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_lens_autofocus 
        FOREIGN KEY (autofocus_type_id) 
        REFERENCES mobile_specs.lookup_autofocus_types(autofocus_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    -- Constraints
    CONSTRAINT chk_megapixels CHECK (megapixels > 0 AND megapixels <= 999.9),
    CONSTRAINT chk_sensor_size_consistency CHECK (
        sensor_size_denominator IS NULL
        OR sensor_size_decimal IS NULL
        OR abs(sensor_size_decimal - (1 / sensor_size_denominator)) < 0.01
    ),
    CONSTRAINT chk_sensor_size_denominator CHECK (sensor_size_denominator IS NULL OR (sensor_size_denominator > 0 AND sensor_size_denominator <= 10)),
    CONSTRAINT chk_sensor_size_decimal CHECK (sensor_size_decimal IS NULL OR (sensor_size_decimal > 0 AND sensor_size_decimal <= 1)),
    CONSTRAINT chk_pixel_size CHECK (pixel_size > 0 AND pixel_size <= 9.99),
    CONSTRAINT chk_aperture CHECK (aperture > 0 AND aperture <= 9.9),
    CONSTRAINT chk_focal_length CHECK (focal_length > 0 AND focal_length <= 1000),
    CONSTRAINT chk_fov CHECK (fov > 0 AND fov <= 200),
    CONSTRAINT chk_digital_zoom CHECK (digital_zoom_capacity IS NULL OR (digital_zoom_capacity > 0 AND digital_zoom_capacity <= 999.9)),
    CONSTRAINT chk_optical_zoom CHECK (optical_zoom_capacity IS NULL OR (optical_zoom_capacity > 0 AND optical_zoom_capacity <= 99.9)),
    CONSTRAINT uq_lens_typed UNIQUE (model_id, lens_type_id);
);

CREATE UNIQUE INDEX uq_lens_null_type
    ON mobile_specs.camera_lens_specs (model_id, fov)
    WHERE lens_type_id IS NULL;
    
-- Trigger
CREATE TRIGGER set_camera_lens_specs_timestamp
    BEFORE UPDATE ON mobile_specs.camera_lens_specs
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.camera_lens_specs
COMMENT ON TABLE mobile_specs.camera_lens_specs IS 
'ENTITY: The detailed technical specifications for each individual camera lens (Rear & Front).
 RELATIONSHIP: One-to-Many (One Phone -> Multiple Lenses).
 GOVERNANCE: RESTRICTED.
 - SCOPE: The raw physics of the camera hardware.
 - CRITICAL: This table balances "Marketing Specs" (Megapixels, Digital Zoom) with "Real Quality Specs" (Pixel Size, Sensor Size, Aperture).
 - AI LOGIC: Use this to debunk "High Megapixel" myths by checking the actual pixel size.';

-- 1. IDENTIFIERS & TYPE
COMMENT ON COLUMN mobile_specs.camera_lens_specs.lens_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.camera_lens_specs.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.camera_lens_specs.lens_type_id IS 
'DEFINITION: Foreign Key to the Optical Classification (Main, Ultra-wide, Periscope).
 AI LOGIC: 
 - "Main": Best all-purpose image quality (low light, portraits, daily shots).
 - "Periscope": Best for DISTANT subjects. Do NOT compare directly with "Main" for low-light or general portraits.
 - "Ultra-wide": Best for landscapes/interiors. Quality drops significantly in low light compared to Main.';

-- 2. SENSOR HARDWARE
COMMENT ON COLUMN mobile_specs.camera_lens_specs.sensor_model IS 
'DEFINITION: The manufacturer model name (e.g., "Sony IMX989", "Samsung GN2").
 AI LOGIC: 
 - Flagship Indicators: "IMX989" (1-inch), "LYT-900", "HP2".
 - Budget Indicators: "JN1" (Tiny sensor used in many budget ultrawides).';

COMMENT ON COLUMN mobile_specs.camera_lens_specs.sensor_type IS 
'DEFINITION: The architectural technology of the sensor.
 EXAMPLES: "BSI CMOS" (Standard), "Stacked CMOS" (Fast).';

COMMENT ON COLUMN mobile_specs.camera_lens_specs.megapixels IS 
'DEFINITION: The total resolution count in Millions of Pixels.
 EXAMPLES: 200.0, 50.0, 12.0.
 AI WARNING: 
 - 200MP is often marketing fluff requiring "Pixel Binning" to be useful.
 - Do not judge quality solely on this number.';

-- 3. SENSOR PHYSICS (The Quality Metrics)
COMMENT ON COLUMN mobile_specs.camera_lens_specs.sensor_size_denominator IS 
'DEFINITION: The "Display Value" for UI presentation.
 EXAMPLE: If sensor is 1/1.56", store "1.56".
 AI LOGIC: Construct the string "1/{value} inch" for the frontend display.';

COMMENT ON COLUMN mobile_specs.camera_lens_specs.sensor_size_decimal IS 
'DEFINITION: The "Math Value" for sorting.
 EXAMPLE: 1/1.56 = 0.6410.
 AI WARNING: 
 - This value is NOT inches. It is a normalized ratio for internal sorting only.
 - NEVER present this raw decimal value directly to users.
 - Use this to mathematically sort phones by "Light Gathering Capability" (Descending = Better).';

COMMENT ON COLUMN mobile_specs.camera_lens_specs.pixel_size IS 
'DEFINITION: The physical size of a single photosite in micrometers (μm).
 EXAMPLES: 0.64 (200MP sensors), 1.6 (Flagship Main).
 AI LOGIC: 
 - Sensors with very small pixels (<0.8μm) often use pixel binning.
 - If megapixels >= 48 AND pixel_size < 1.0μm, assume binned output (12MP) unless stated otherwise.
 - Large (> 1.2μm): Excellent native low-light performance.';

-- 4. OPTICS & FIELD OF VIEW
COMMENT ON COLUMN mobile_specs.camera_lens_specs.aperture IS 
'DEFINITION: The f-stop number (Lens opening size).
 EXAMPLE: 1.8 (f/1.8).
 AI WARNING: 
 - Aperture must be evaluated TOGETHER with sensor size.
 - f/1.8 on a tiny sensor is NOT equivalent to f/1.8 on a 1-inch sensor (due to crop factor/total light gathering).';

COMMENT ON COLUMN mobile_specs.camera_lens_specs.focal_length IS 
'DEFINITION: The 35mm equivalent focal length.
 EXAMPLES: 23mm (Main), 13mm (Ultra-wide), 120mm (5x Zoom).';

COMMENT ON COLUMN mobile_specs.camera_lens_specs.fov IS 
'DEFINITION: Field of View in degrees.
 EXAMPLES: 120 (Standard Ultra-wide), 90, 33.';

-- 5. ZOOM CAPABILITIES
COMMENT ON COLUMN mobile_specs.camera_lens_specs.optical_zoom_capacity IS 
'DEFINITION: The native lossless magnification factor.
 EXAMPLES: 3.0 (3x), 5.0 (5x), 10.0 (10x).
 AI LOGIC: 
 - True optical zoom requires a dedicated lens with different focal length.
 - Sensor crop ("In-sensor zoom" or "Lossless crop") must NOT be recorded here. It is a software feature of the Main lens.';

COMMENT ON COLUMN mobile_specs.camera_lens_specs.digital_zoom_capacity IS 
'DEFINITION: The maximum software-cropped zoom level.
 EXAMPLES: 30.0, 100.0 ("Space Zoom").
 AI WARNING: Purely marketing. Quality degrades rapidly.';

-- 6. FOCUS & FEATURES
COMMENT ON COLUMN mobile_specs.camera_lens_specs.autofocus_type_id IS 
'DEFINITION: FK to the Autofocus technology.
 AI LOGIC: "Fixed Focus" on an Ultra-wide lens = No Macro capability.';

COMMENT ON COLUMN mobile_specs.camera_lens_specs.is_macro_capable IS 
'DEFINITION: Boolean flag. TRUE if the lens can focus at very short distances (e.g., 2-4cm).
 AI LOGIC: Use this to identify "High-End Ultra-Wides" that replace dedicated macro lenses.';

COMMENT ON COLUMN mobile_specs.camera_lens_specs.lens_features IS 
'DEFINITION: Text list of optical coatings and lens structures.
 EXAMPLES: "8P Lens", "Zeiss T* Coating", "ALD".';

-- Indexes
CREATE INDEX idx_lens_model ON mobile_specs.camera_lens_specs(model_id);
CREATE INDEX idx_lens_type ON mobile_specs.camera_lens_specs(lens_type_id);
CREATE INDEX idx_lens_megapixels ON mobile_specs.camera_lens_specs(megapixels);
CREATE INDEX idx_lens_sensor_size ON mobile_specs.camera_lens_specs(sensor_size_decimal);
CREATE INDEX idx_lens_aperture ON mobile_specs.camera_lens_specs(aperture);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('camera_lens_specs', 'lookup_lens_types', 'lookup_autofocus_types', 
                     'lookup_stabilization_types', 'lens_stabilization')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;

-- Step 15.3 JUNCTION TABLE FOR IMAGE STABILIZATION (MANY-TO-MANY)

CREATE TABLE mobile_specs.lens_stabilization (
    lens_id INTEGER NOT NULL,
    stabilization_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (lens_id, stabilization_id),
    
    CONSTRAINT fk_lens_stab_lens 
        FOREIGN KEY (lens_id) 
        REFERENCES mobile_specs.camera_lens_specs(lens_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_lens_stab_stabilization 
        FOREIGN KEY (stabilization_id) 
        REFERENCES mobile_specs.lookup_stabilization_types(stabilization_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_lens_stabilization_timestamp
    BEFORE UPDATE ON mobile_specs.lens_stabilization
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lens_stabilization
COMMENT ON TABLE mobile_specs.lens_stabilization IS 
'ENTITY: Junction table linking specific lenses to their stabilization technologies.
 RELATIONSHIP: Many-to-Many (One Lens <-> Many Stabilization Types).
 EXAMPLES: 
 - "Main Lens" -> "OIS" AND "EIS".
 - "Ultra-wide Lens" -> "EIS" only.
 GOVERNANCE: SAFE.
 - CRITICAL LOGIC: 
   - Verify OIS specifically for "Telephoto" lenses. 
   - A Telephoto lens WITHOUT OIS is useless for handheld zoom shots (will be blurry).
   - Use this table to catch "Fake OIS" marketing where OIS is only on the main lens, not the zoom.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lens_stabilization.lens_id IS 
'DEFINITION: Foreign Key to the specific lens.
 AI LOGIC: Check the "lens_type_id" of this lens to give context (e.g., "Main has OIS, but Ultra-wide does not").';

COMMENT ON COLUMN mobile_specs.lens_stabilization.stabilization_id IS 
'DEFINITION: Foreign Key to the stabilization technology.
 AI LOGIC: 
 - "Gimbal OIS": Highest tier video stability.
 - "OIS": Essential for Night Mode.
 - "EIS": Standard for video.';

CREATE INDEX idx_lens_stab_lens ON mobile_specs.lens_stabilization(lens_id);
CREATE INDEX idx_lens_stab_stabilization ON mobile_specs.lens_stabilization(stabilization_id);


-- Step 16: Camera features table
-- Step 16.1: MASTER CAMERA FEATURES TABLE (The Dictionary)

CREATE TABLE mobile_specs.lookup_camera_features (
    feature_id SERIAL PRIMARY KEY,
    feature_name VARCHAR(100) NOT NULL UNIQUE,  -- Standardized name: "Low-Light Photography"
    category VARCHAR(50) NOT NULL,              -- Main grouping
    subcategory VARCHAR(50),                     -- Fine-grained grouping
    description TEXT,
    feature_type VARCHAR(15) NOT NULL CHECK (feature_type IN ('Photography', 'Videography', 'Both')),
    is_ai_powered BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_camera_features_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_camera_features
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_camera_features
COMMENT ON TABLE mobile_specs.lookup_camera_features IS 
'ENTITY: The "Rosetta Stone" of camera capabilities. A standardized, brand-agnostic dictionary.
 EXAMPLES: "Night Mode", "Astro Mode", "Action Mode".
 GOVERNANCE: STRICTLY CONTROLLED.
 - CRITICAL RULE: DO NOT insert brand-specific marketing terms here.
   - WRONG: Insert "Samsung Nightography".
   - RIGHT: Insert "Night Mode" here. Then map "Nightography" in the "lookup_feature_aliases" table.
 - PURPOSE: Allows comparing an iPhone''s "Night Mode" with Samsung''s "Nightography" as the exact same feature.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_camera_features.feature_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_camera_features.feature_name IS 
'DEFINITION: The standardized, generic technical name.
 EXAMPLE: "Cinematic Mode" (Generic) vs "Cinematic Blur" (Pixel) vs "Cinematic Video" (Apple).
 AI LOGIC: Use this name for cross-brand comparisons.';

COMMENT ON COLUMN mobile_specs.lookup_camera_features.category IS 
'DEFINITION: High-level grouping for UI sections.
 VALUES: "Shooting Modes", "AI Features", "Stabilization", "Pro Mode".';

COMMENT ON COLUMN mobile_specs.lookup_camera_features.subcategory IS 
'DEFINITION: Fine-grained grouping for filtering.
 EXAMPLE: Category="Shooting Modes", Subcategory="Low Light".';

COMMENT ON COLUMN mobile_specs.lookup_camera_features.feature_type IS 
'DEFINITION: Functional scope.
 VALUES: "Photography" (Stills only), "Videography" (Video only), "Both".
 AI LOGIC: Use this to filter features when a user specifically asks about "Video features".';

COMMENT ON COLUMN mobile_specs.lookup_camera_features.is_ai_powered IS 
'DEFINITION: Boolean flag for Computational Photography features.
 AI LOGIC: 
 - TRUE for "Magic Eraser", "Best Take", "Scene Optimization".
 - Use this to answer "Which phones have AI cameras?".';

-- Performance indexes
CREATE INDEX idx_camera_features_category ON mobile_specs.lookup_camera_features(category);
CREATE INDEX idx_camera_features_subcategory ON mobile_specs.lookup_camera_features(subcategory);
CREATE INDEX idx_camera_features_type ON mobile_specs.lookup_camera_features(feature_type);
CREATE INDEX idx_camera_features_ai ON mobile_specs.lookup_camera_features(is_ai_powered);

-- Step 16.2 BRAND-SPECIFIC ALIASES TABLE (The Translator)

CREATE TABLE mobile_specs.lookup_feature_aliases (
    alias_id SERIAL PRIMARY KEY,
    feature_id INTEGER NOT NULL,
    brand_alias VARCHAR(100) NOT NULL,          -- "Nightography", "Night Sight"
    brand_id INTEGER,                            -- Optional: links to brands table
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT fk_alias_feature 
        FOREIGN KEY (feature_id) 
        REFERENCES mobile_specs.lookup_camera_features(feature_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_alias_brand 
        FOREIGN KEY (brand_id) 
        REFERENCES public.brands(brand_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE
    );

-- Trigger
CREATE TRIGGER set_lookup_feature_aliases_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_feature_aliases
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_feature_aliases
COMMENT ON TABLE mobile_specs.lookup_feature_aliases IS 
'ENTITY: The "Translator" table that maps proprietary marketing terms to standardized technical features.
 RELATIONSHIP: Many-to-One (Many Aliases -> One Standard Feature).
 EXAMPLES: 
 - "Nightography" (Samsung) -> Maps to Standard: "Low-Light Photography".
 - "Cinematic Blur" (Pixel) -> Maps to Standard: "Cinematic Video".
 - "Action Mode" (Apple)     -> Maps to Standard: "Super Steady Video".
 GOVERNANCE: SAFE.
 - DATA INTEGRITY: Tuple (brand_alias, brand_id) MUST be unique.
 - CRITICAL AI LOGIC: 
   - When a user asks "Does it have Nightography?", the AI MUST:
     1. Search this table for the string "Nightography".
     2. Resolve it to the generic "feature_id".
     3. Filter phones that possess this generic feature.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_feature_aliases.alias_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_feature_aliases.feature_id IS 
'DEFINITION: The "True Meaning" (Foreign Key to the standard dictionary).
 AI LOGIC: The destination of the translation. The AI uses this ID for all actual filtering.';

COMMENT ON COLUMN mobile_specs.lookup_feature_aliases.brand_alias IS 
'DEFINITION: The specific marketing string used by the OEM.
 CONSTRAINTS: Unique per Brand (or globally unique where possible).
 EXAMPLE: "Moon Mode", "Space Zoom", "ProRes".
 AI LOGIC: 
 - Matches specific user queries.
 - PREVENTS HALLUCINATION: If a user asks for "ProRes" on a Samsung, this table restricts the match to Apple-only context if defined with brand_id.';

COMMENT ON COLUMN mobile_specs.lookup_feature_aliases.brand_id IS 
'DEFINITION: Foreign Key to the brand that owns this term.
 AI LOGIC: Disambiguator. 
 - If "Portrait Mode" is used by both Apple and Samsung, this column separates the two definitions if their implementation differs.';

-- Prevent duplicate aliases per brand
-- Brand-specific aliases
CREATE UNIQUE INDEX ux_feature_alias_brand
ON mobile_specs.lookup_feature_aliases (brand_alias, brand_id)
WHERE brand_id IS NOT NULL;

-- Brand-agnostic aliases
CREATE UNIQUE INDEX ux_feature_alias_global
ON mobile_specs.lookup_feature_aliases (brand_alias)
WHERE brand_id IS NULL;

-- Performance indexes
CREATE INDEX idx_feature_aliases_feature ON mobile_specs.lookup_feature_aliases(feature_id);
CREATE INDEX idx_feature_aliases_brand ON mobile_specs.lookup_feature_aliases(brand_id);
CREATE INDEX idx_feature_aliases_name ON mobile_specs.lookup_feature_aliases(brand_alias);

-- Step 16.3 JUNCTION TABLE (The Connections)

CREATE TABLE mobile_specs.phone_camera_features (
    model_id INTEGER NOT NULL,
    feature_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, feature_id),
    
    CONSTRAINT fk_phone_camera_feat_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_camera_feat_feature 
        FOREIGN KEY (feature_id) 
        REFERENCES mobile_specs.lookup_camera_features(feature_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_camera_features_timestamp
    BEFORE UPDATE ON mobile_specs.phone_camera_features
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_camera_features
COMMENT ON TABLE mobile_specs.phone_camera_features IS 
'ENTITY: Junction table associating specific phones with standardized camera capabilities.
 RELATIONSHIP: Many-to-Many (One Phone <-> Many Standard Features).
 EXAMPLES: "Galaxy S24 Ultra" <-> "Low-Light Photography" (Feature ID #45).
 GOVERNANCE: SAFE.
 - CRITICAL AI WORKFLOW: 
   1. User asks: "Does S24 have Nightography?"
   2. AI resolves "Nightography" -> "Low-Light Photography" (via lookup_feature_aliases).
   3. AI queries THIS table for "Low-Light Photography" on the S24.
 - DATA TRUTH: This table contains NO marketing terms, only technical facts.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_camera_features.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_camera_features.feature_id IS 
'DEFINITION: Foreign Key to the Standardized Feature Dictionary.
 AI LOGIC: 
 - This ID represents the TECHNICAL capability, stripped of marketing branding.
 - Use this column for cross-brand comparisons (e.g., "Compare Night Mode on iPhone vs Samsung").
 - QUERY TIP: To find "All phones with 4K Video", filter by this ID.';

-- Performance indexes
CREATE INDEX idx_phone_camera_feat_feature ON mobile_specs.phone_camera_features(feature_id);

-- Step 16.4 COMPREHENSIVE CAMERA FEATURES - 16 CATEGORIES

INSERT INTO mobile_specs.lookup_camera_features 
(feature_name, category, subcategory, description, feature_type, is_ai_powered) 
VALUES

-- ==================== CATEGORY 1: SHOOTING MODES (PHOTOGRAPHY) ====================
('Standard Photo Mode', 'Shooting Modes (Photography)', 'Basic', 'Standard photo capture', 'Photography', FALSE),
('Portrait Mode', 'Shooting Modes (Photography)', 'Portrait', 'Portrait mode with depth effect', 'Photography', FALSE),
('Night Mode', 'Shooting Modes (Photography)', 'Low Light', 'Night/low-light photography', 'Photography', FALSE),
('Macro Photography', 'Shooting Modes (Photography)', 'Macro', 'Close-up macro photography', 'Photography', FALSE),
('Super Macro', 'Shooting Modes (Photography)', 'Macro', 'Ultra close-up macro mode', 'Photography', FALSE),
('Ultra-Wide Macro', 'Shooting Modes (Photography)', 'Macro', 'Ultra-wide lens macro mode', 'Photography', FALSE),
('Tele Macro', 'Shooting Modes (Photography)', 'Macro', 'Telephoto macro photography', 'Photography', FALSE),
('Panorama Mode', 'Shooting Modes (Photography)', 'Panorama', 'Panoramic photo stitching', 'Photography', FALSE),
('High Resolution Photo', 'Shooting Modes (Photography)', 'High-Res', 'High resolution photo capture', 'Photography', FALSE),
('Astrophotography', 'Shooting Modes (Photography)', 'Astro', 'Astrophotography mode', 'Photography', TRUE),
('Supermoon Mode', 'Shooting Modes (Photography)', 'Astro', 'Moon photography mode', 'Photography', TRUE),
('Long Exposure', 'Shooting Modes (Photography)', 'Creative', 'Long exposure photography', 'Photography', FALSE),
('Action Shot', 'Shooting Modes (Photography)', 'Action', 'Fast action photography', 'Photography', TRUE),
('Action Pan', 'Shooting Modes (Photography)', 'Action', 'Action panning mode', 'Photography', TRUE),
('Group Shot', 'Shooting Modes (Photography)', 'Group', 'Group photo optimization', 'Photography', TRUE),
('Photo Booth', 'Shooting Modes (Photography)', 'Fun', 'Photo booth mode with effects', 'Photography', FALSE),
('Scene Detection', 'Shooting Modes (Photography)', 'AI Scene', 'AI scene recognition', 'Photography', TRUE),
('Scene Mode', 'Shooting Modes (Photography)', 'Scene', 'Scene-specific optimization', 'Photography', FALSE),
('Food Mode', 'Shooting Modes (Photography)', 'Scene', 'Food photography optimization', 'Photography', TRUE),
('Stage Mode', 'Shooting Modes (Photography)', 'Scene', 'Stage/performance photography', 'Photography', FALSE),
('Landscape Photo', 'Shooting Modes (Photography)', 'Landscape', 'Landscape photography mode', 'Photography', FALSE),
('Snapshot Mode', 'Shooting Modes (Photography)', 'Quick', 'Quick snapshot capture', 'Photography', FALSE),
('Spatial Photos', 'Shooting Modes (Photography)', '3D', '3D spatial photo capture', 'Photography', FALSE),
('High-Res Portrait', 'Shooting Modes (Photography)', 'Portrait', 'High resolution portrait mode', 'Photography', FALSE),

-- ==================== CATEGORY 2: SHOOTING MODES (VIDEOGRAPHY) ====================
('Standard Video Recording', 'Shooting Modes (Videography)', 'Basic', 'Standard video recording', 'Videography', FALSE),
('Slow Motion Video', 'Shooting Modes (Videography)', 'Slow Motion', 'Slow motion video recording', 'Videography', FALSE),
('Portrait Video', 'Shooting Modes (Videography)', 'Portrait', 'Portrait mode for video', 'Videography', TRUE),
('Cinematic Mode', 'Shooting Modes (Videography)', 'Cinematic', 'Cinematic video with depth effects', 'Videography', TRUE),
('Cinematic Blur', 'Shooting Modes (Videography)', 'Cinematic', 'Cinematic background blur', 'Videography', TRUE),
('Cinematic Pan', 'Shooting Modes (Videography)', 'Cinematic', 'Cinematic panning mode', 'Videography', TRUE),
('Time-Lapse Video', 'Shooting Modes (Videography)', 'Time-Lapse', 'Time-lapse video recording', 'Videography', FALSE),
('Hyperlapse Video', 'Shooting Modes (Videography)', 'Time-Lapse', 'Hyperlapse with stabilization', 'Videography', FALSE),
('Astro Time-Lapse', 'Shooting Modes (Videography)', 'Time-Lapse', 'Astrophotography time-lapse', 'Videography', TRUE),
('Night Video Recording', 'Shooting Modes (Videography)', 'Low Light', 'Night/low-light video', 'Videography', TRUE),
('Night Sight Video', 'Shooting Modes (Videography)', 'Low Light', 'Enhanced night video mode', 'Videography', TRUE),
('Action Mode Video', 'Shooting Modes (Videography)', 'Action', 'Action mode for sports/movement', 'Videography', FALSE),
('Macro Video', 'Shooting Modes (Videography)', 'Macro', 'Macro video recording', 'Videography', FALSE),
('Camcorder Mode', 'Shooting Modes (Videography)', 'Basic', 'Dedicated camcorder mode', 'Videography', FALSE),
('Spatial Video', 'Shooting Modes (Videography)', '3D', '3D spatial video capture', 'Videography', FALSE),
('QuickTake Video', 'Shooting Modes (Videography)', 'Quick', 'Quick video from photo mode', 'Videography', FALSE),
('Dual Recording', 'Shooting Modes (Videography)', 'Multi-Camera', 'Front + rear simultaneous video', 'Videography', FALSE),

-- ==================== CATEGORY 3: LENS & OPTICS TECHNOLOGY ====================
('ZEISS Optics', 'Lens & Optics Technology', 'Optical Hardware', 'ZEISS branded optics', 'Both', FALSE),
('ZEISS T* Lens Coating', 'Lens & Optics Technology', 'Optical Hardware', 'ZEISS T* anti-reflective coating', 'Both', FALSE),
('Sapphire Crystal Lens Cover', 'Lens & Optics Technology', 'Optical Hardware', 'Sapphire crystal lens protection', 'Both', FALSE),
('Lens Correction', 'Lens & Optics Technology', 'Image Processing', 'Automatic lens distortion correction', 'Both', TRUE),
('Customizable Default Lens', 'Lens & Optics Technology', 'User Preference', 'Set preferred default camera lens', 'Photography', FALSE),
('Autofocus with Focus Pixels', 'Lens & Optics Technology', 'Focus System', 'Focus pixel technology', 'Both', FALSE),

-- ==================== CATEGORY 4: ZOOM CAPABILITIES ====================
('Optical Zoom', 'Zoom Capabilities', 'Hardware Zoom', 'Hardware-based optical zoom', 'Both', FALSE),
('Digital Zoom', 'Zoom Capabilities', 'Software Zoom', 'Software-based digital zoom', 'Both', TRUE),
('Super Resolution Zoom', 'Zoom Capabilities', 'AI Zoom', 'AI-enhanced zoom quality', 'Both', TRUE),
('Zoom Enhance', 'Zoom Capabilities', 'AI Zoom', 'AI-powered zoom enhancement', 'Photography', TRUE),
('Audio Zoom', 'Zoom Capabilities', 'Audio Enhancement', 'Audio focus during video zoom', 'Videography', FALSE),
('Pro-Res Zoom', 'Zoom Capabilities', 'Pro Zoom', 'Professional resolution zoom', 'Both', FALSE),
('Tap to Zoom and Rotate', 'Zoom Capabilities', 'Control', 'Tap gesture zoom control', 'Both', FALSE),
('Playback Zoom', 'Zoom Capabilities', 'Playback', 'Zoom during video playback', 'Videography', FALSE),

-- ==================== CATEGORY 5: STABILIZATION ====================
('Optical Image Stabilization', 'Stabilization', 'Hardware', 'OIS - Hardware-based stabilization', 'Both', FALSE),
('Digital Image Stabilization', 'Stabilization', 'Software', 'EIS - Software-based stabilization', 'Both', FALSE),
('Video Stabilization', 'Stabilization', 'Software', 'General video stabilization', 'Videography', FALSE),
('Fused Video Stabilization', 'Stabilization', 'Software', 'Advanced fused stabilization', 'Videography', FALSE),
('Cinematic Video Stabilization', 'Stabilization', 'Software', 'Cinematic video stabilization', 'Videography', FALSE),
('Cinematic Pan Stabilization', 'Stabilization', 'Software', 'Smooth cinematic panning', 'Videography', FALSE),
('Locked Video Stabilization', 'Stabilization', 'Software', 'Locked/gimbal-style stabilization', 'Videography', FALSE),
('Active Video Stabilization', 'Stabilization', 'Software', 'Active/action mode stabilization', 'Videography', FALSE),
('Ultra-Stabilized Video', 'Stabilization', 'Software', 'Ultra-stable video recording', 'Videography', FALSE),
('Advanced Stabilization', 'Stabilization', 'Software', 'Advanced stabilization system', 'Both', FALSE),
('Auto Image Stabilization', 'Stabilization', 'Software', 'Automatic image stabilization', 'Photography', FALSE),
('Horizon Lock', 'Stabilization', 'Software', 'Horizon leveling during recording', 'Videography', FALSE),
('Time-Lapse with Stabilization', 'Stabilization', 'Software', 'Stabilized time-lapse recording', 'Videography', FALSE),
('Adaptive VDIS', 'Stabilization', 'Software', 'Adaptive video digital image stabilization', 'Videography', FALSE),
('Super Steady', 'Stabilization', 'Software', 'Super steady video mode', 'Videography', FALSE),

-- ==================== CATEGORY 6: AUTOFOCUS SYSTEM ====================
('Phase Detection Autofocus', 'Autofocus System', 'Hardware AF', 'PDAF system', 'Both', FALSE),
('Laser Autofocus', 'Autofocus System', 'Hardware AF', 'Laser-based autofocus', 'Both', FALSE),
('Continuous Autofocus', 'Autofocus System', 'Software AF', 'Continuous AF during video', 'Videography', FALSE),
('Object Tracking Autofocus', 'Autofocus System', 'AI AF', 'AI object tracking autofocus', 'Both', TRUE),
('Auto Focus Tracking', 'Autofocus System', 'AI AF', 'Focus tracking system', 'Both', TRUE),
('Touch Focus', 'Autofocus System', 'Manual AF', 'Tap to focus', 'Both', FALSE),
('Focus Control', 'Autofocus System', 'Manual AF', 'Manual focus control', 'Both', FALSE),
('Super Quad-Pixel AF', 'Autofocus System', 'Hardware AF', 'Super quad-pixel autofocus', 'Both', FALSE),
('Multi-directional AF', 'Autofocus System', 'Hardware AF', 'Multi-directional autofocus', 'Both', FALSE),
('Macro Focus', 'Autofocus System', 'Macro AF', 'Macro focusing system', 'Both', FALSE),
('Face Detection', 'Autofocus System', 'Detection', 'Face detection autofocus', 'Both', TRUE),

-- ==================== CATEGORY 7: PRO MODE/RAW/MANUAL CONTROLS ====================
('Pro Mode', 'Pro Mode/RAW/Manual', 'Full Manual', 'Professional manual controls', 'Photography', FALSE),
('Manual White Balance', 'Pro Mode/RAW/Manual', 'White Balance', 'Manual white balance adjustment', 'Photography', FALSE),
('Manual ISO', 'Pro Mode/RAW/Manual', 'ISO Control', 'Manual ISO control', 'Photography', FALSE),
('Manual Exposure', 'Pro Mode/RAW/Manual', 'Exposure', 'Manual exposure compensation', 'Photography', FALSE),
('Manual Shutter Speed', 'Pro Mode/RAW/Manual', 'Shutter Control', 'Manual shutter speed control', 'Photography', FALSE),
('RAW Capture', 'Pro Mode/RAW/Manual', 'RAW Format', 'RAW photo capture', 'Photography', FALSE),
('ProRAW Capture', 'Pro Mode/RAW/Manual', 'RAW Format', 'Apple ProRAW format', 'Photography', FALSE),
('Expert RAW', 'Pro Mode/RAW/Manual', 'RAW Format', 'Samsung Expert RAW app support', 'Photography', FALSE),
('Log Video Recording', 'Pro Mode/RAW/Manual', 'Video Log', 'Log video for color grading', 'Videography', FALSE),
('Apple Log', 'Pro Mode/RAW/Manual', 'Video Log', 'Apple Log video format', 'Videography', FALSE),
('Photographic Styles', 'Pro Mode/RAW/Manual', 'Style Presets', 'Custom photographic styles', 'Photography', FALSE),
('Signature Style', 'Pro Mode/RAW/Manual', 'Style Presets', 'Personal signature style', 'Photography', FALSE),
('3D LUT Import', 'Pro Mode/RAW/Manual', 'Color Grading', '3D LUT color grading import', 'Photography', FALSE),
('Camera Control', 'Pro Mode/RAW/Manual', 'Manual Control', 'Advanced camera control system', 'Both', FALSE),
('Focus & Depth Control', 'Pro Mode/RAW/Manual', 'Depth Control', 'Manual focus and depth adjustment', 'Photography', FALSE),
('Pro Controls', 'Pro Mode/RAW/Manual', 'Full Manual', 'Professional control suite', 'Photography', FALSE),

-- ==================== CATEGORY 8: HDR & COMPUTATIONAL PHOTOGRAPHY ====================
('HDR Photography', 'HDR & Computational', 'HDR', 'High Dynamic Range photo processing', 'Photography', TRUE),
('Smart HDR', 'HDR & Computational', 'HDR', 'AI-powered Smart HDR', 'Photography', TRUE),
('Ultra HDR', 'HDR & Computational', 'HDR', 'Ultra HDR processing', 'Photography', TRUE),
('Deep Fusion', 'HDR & Computational', 'AI Processing', 'Apple Deep Fusion processing', 'Photography', TRUE),
('Photonic Engine', 'HDR & Computational', 'AI Processing', 'Apple Photonic Engine', 'Photography', TRUE),
('AI Photo Enhancement', 'HDR & Computational', 'AI Processing', 'AI-powered photo enhancement', 'Photography', TRUE),
('Photo Unblur', 'HDR & Computational', 'AI Restoration', 'AI photo unblurring', 'Photography', TRUE),
('Face Unblur', 'HDR & Computational', 'AI Restoration', 'AI face unblurring', 'Photography', TRUE),
('Auto Unblur', 'HDR & Computational', 'AI Restoration', 'Automatic photo unblurring', 'Photography', TRUE),
('Real Tone', 'HDR & Computational', 'Color Processing', 'Accurate skin tone representation', 'Photography', TRUE),
('Wide Color Capture', 'HDR & Computational', 'Color Gamut', 'Wide color gamut capture', 'Photography', FALSE),

-- ==================== CATEGORY 9: AUDIO FEATURES ====================
('Spatial Audio Recording', 'Audio Features', 'Spatial Audio', 'Spatial audio recording for video', 'Videography', FALSE),
('Stereo Recording', 'Audio Features', 'Stereo', 'Stereo audio recording', 'Videography', FALSE),
('Studio-Quality Microphones', 'Audio Features', 'High-Quality Mics', 'Studio-quality microphones', 'Videography', FALSE),
('Wind Noise Reduction', 'Audio Features', 'Noise Reduction', 'Wind noise cancellation', 'Videography', TRUE),
('Audio Mix Control', 'Audio Features', 'Audio Control', 'Audio mixing controls for video', 'Videography', FALSE),

-- ==================== CATEGORY 10: HIGH RESOLUTION FEATURES ====================
('High-Res Photos', 'High Resolution', 'Photo Resolution', 'High resolution photo capture', 'Photography', FALSE),
('Ultra HD Photo', 'High Resolution', 'Photo Resolution', 'Ultra high definition photos', 'Photography', FALSE),
('48MP Macro Photography', 'High Resolution', 'Macro Resolution', '48MP macro photography', 'Photography', FALSE),
('50MP High-Res Portrait', 'High Resolution', 'Portrait Resolution', '50MP portrait mode', 'Photography', FALSE),
('63MP Panorama', 'High Resolution', 'Panorama Resolution', 'Up to 63MP panoramic photos', 'Photography', FALSE),

-- ==================== CATEGORY 11: AI POWERED FEATURES ====================
('AI Erase', 'AI Powered Features', 'AI Editing', 'AI object removal', 'Photography', TRUE),
('Face Retouch', 'AI Powered Features', 'Beauty Mode', 'Face beautification', 'Photography', TRUE),
('Auto Smile Capture', 'AI Powered Features', 'Smart Capture', 'Automatic smile detection', 'Photography', TRUE),
('Red-Eye Correction', 'AI Powered Features', 'Correction', 'Automatic red-eye removal', 'Photography', TRUE),
('Auto Best Take', 'AI Powered Features', 'Smart Selection', 'AI selects best photo from burst', 'Photography', TRUE),
('Top Shot', 'AI Powered Features', 'Smart Selection', 'Recommends best shot', 'Photography', TRUE),
('Best Take', 'AI Powered Features', 'Smart Selection', 'Best shot recommendation', 'Photography', TRUE),
('Add Me Feature', 'AI Powered Features', 'Group Photo AI', 'Add photographer to group photo', 'Photography', TRUE),
('Frequent Faces', 'AI Powered Features', 'AI Recognition', 'Prioritize frequent faces', 'Photography', TRUE),
('Portrait Lighting', 'AI Powered Features', 'Lighting Effects', 'Portrait lighting effects', 'Photography', TRUE),
('Portrait Blur Control', 'AI Powered Features', 'Depth Control', 'Adjustable background blur', 'Photography', TRUE),
('Next-Gen Portraits', 'AI Powered Features', 'Advanced Portrait', 'Advanced portrait mode', 'Photography', TRUE),
('ZEISS Multifocal Portrait', 'AI Powered Features', 'Advanced Portrait', 'Multiple focal points in portrait', 'Photography', TRUE),
('Video Boost', 'AI Powered Features', 'Video AI', 'AI video quality boost', 'Videography', TRUE),
('Camera Coach', 'AI Powered Features', 'AI Assistant', 'AI camera coaching', 'Both', TRUE),
('Auto Frame', 'AI Powered Features', 'AI Framing', 'AI auto-framing for subjects', 'Videography', TRUE),

-- ==================== CATEGORY 12: SPECIAL EFFECTS & FILTERS ====================
('Live Filters', 'Special Effects', 'Real-Time Effects', 'Real-time filter preview', 'Both', FALSE),
('Live Photos', 'Special Effects', 'Live Content', 'Live Photos capture', 'Photography', FALSE),
('Animoji & Memoji', 'Special Effects', 'AR Effects', 'Animated emoji creation', 'Photography', TRUE),
('Tilt-Shift Effect', 'Special Effects', 'Miniature Effect', 'Tilt-shift miniature effect', 'Photography', FALSE),
('Camera Cartoon', 'Special Effects', 'Cartoon Filter', 'Cartoon effect filter', 'Photography', TRUE),
('Gesture Selfie', 'Special Effects', 'Gesture Control', 'Gesture-based selfie capture', 'Photography', TRUE),

-- ==================== CATEGORY 13: MULTI-CAPTURE ====================
('Burst Mode', 'Multi-Capture', 'Continuous Capture', 'Continuous burst photography', 'Photography', FALSE),
('Continuous Shooting', 'Multi-Capture', 'Continuous Capture', 'Continuous shooting mode', 'Photography', FALSE),
('Single Take', 'Multi-Capture', 'Multi-Format', 'Multi-format single capture', 'Both', TRUE),
('Dual Capture', 'Multi-Capture', 'Multi-Camera', 'Front + rear simultaneous capture', 'Both', FALSE),
('Take Photo While Recording', 'Multi-Capture', 'Simultaneous', 'Capture stills during video', 'Both', FALSE),
('Take 8MP Stills While Recording', 'Multi-Capture', 'Simultaneous', 'Capture 8MP photos during 4K video', 'Both', FALSE),

-- ==================== CATEGORY 14: METADATA & GEOTAGGING ====================
('Geotagging', 'Metadata & Geotagging', 'Location', 'GPS location tagging', 'Both', FALSE),

-- ==================== CATEGORY 15: DOCUMENT CAPTURE ====================
('Document Scan', 'Document Capture', 'Scanning', 'Document scanning and enhancement', 'Photography', TRUE),
('Scan Powered By Adobe', 'Document Capture', 'Scanning', 'Adobe-powered document scanning', 'Photography', TRUE),

-- ==================== CATEGORY 16: OTHER FEATURES/MISCELLANEOUS ====================
('Self-Timer', 'Other Features', 'Timer', 'Self-timer for delayed capture', 'Photography', FALSE),
('Center Stage', 'Other Features', 'AI Framing', 'Auto-framing for video calls/photos', 'Both', TRUE),
('External Display Preview', 'Other Features', 'Display', 'Preview on external display', 'Both', FALSE),
('Instant Review', 'Other Features', 'Review', 'Instant photo review', 'Photography', FALSE),
('QR/Barcode Scanner', 'Other Features', 'Scanner', 'QR and barcode scanning', 'Photography', FALSE),
('Dedicated Video Chip', 'Other Features', 'Hardware', 'Dedicated video processing chip', 'Videography', FALSE),
('Genlock Support', 'Other Features', 'Pro Video', 'Genlock synchronization support', 'Videography', FALSE),

-- ==================== VIDEO FORMAT FEATURES (kept for reference) ====================
('HDR10+ Video', 'Shooting Modes (Videography)', 'HDR Video', 'HDR10+ video recording', 'Videography', FALSE),
('Dolby Vision Video', 'Shooting Modes (Videography)', 'HDR Video', 'Dolby Vision HDR video', 'Videography', FALSE),
('10-bit Video', 'Shooting Modes (Videography)', 'High Color', '10-bit color depth video', 'Videography', FALSE),
('ProRes Video', 'Shooting Modes (Videography)', 'Pro Format', 'Apple ProRes video recording', 'Videography', FALSE),
('ProRes RAW', 'Shooting Modes (Videography)', 'Pro Format', 'Apple ProRes RAW video', 'Videography', FALSE),
('Academy Color Encoding', 'Shooting Modes (Videography)', 'Pro Format', 'ACES color encoding', 'Videography', FALSE)
ON CONFLICT (feature_name) DO NOTHING;


-- Step 17: OS and security table
-- Step 17.1: LOOKUP TABLES FOR OS AND SECURITY

-- OS Versions Lookup
CREATE TABLE mobile_specs.lookup_os_versions (
    os_id SERIAL PRIMARY KEY,
    os_name VARCHAR(50) NOT NULL UNIQUE,
    os_family VARCHAR(20) NOT NULL,  -- "Android", "iOS", "HarmonyOS", "Custom"
    version_number DECIMAL(4,1),  -- 15.0, 18.1, etc.
    release_date DATE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT chk_os_family CHECK (os_family IN ('Android', 'iOS', 'HarmonyOS', 'iPadOS', 'Custom'))
);

-- Trigger
CREATE TRIGGER set_lookup_os_versions_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_os_versions
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_os_versions
COMMENT ON TABLE mobile_specs.lookup_os_versions IS 
'ENTITY: Registry of MAJOR Operating System releases.
 EXAMPLES: "Android 14", "iOS 17", "HarmonyOS 4.0".
 GOVERNANCE: RESTRICTED.
 - CRITICAL SCOPE: This table tracks GENERATIONS, not patches.
 - USAGE: Used to determine the "Out-of-the-box" software platform.
 - AI LOGIC: 
   - Use "os_family" to strictly separate ecosystems.
   - NEVER compare Android versions numerically against iOS versions.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_os_versions.os_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_os_versions.os_name IS 
'DEFINITION: The common marketing name.
 CONSTRAINTS: Unique.
 EXAMPLES: "Android 15", "iOS 18".';

COMMENT ON COLUMN mobile_specs.lookup_os_versions.os_family IS 
'DEFINITION: The core kernel/ecosystem family.
 VALUES: "Android", "iOS", "HarmonyOS".
 AI LOGIC: 
 - "Android": Open ecosystem.
 - "iOS": Closed ecosystem (Apple only).
 - "HarmonyOS": Huawei ecosystem (Flag lack of Google Play Services if applicable).';

COMMENT ON COLUMN mobile_specs.lookup_os_versions.version_number IS 
'DEFINITION: Major OS version number for high-level comparison.
 EXAMPLE: 14.0 (for Android 14), 17.0 (for iOS 17).
 AI RULES:
 - Store ONLY the MAJOR version here.
 - Minor/Patch versions (e.g., 17.2.1, 14 QPR2) must NOT be stored here.
 - Truncate inputs: "iOS 17.2.1" -> Map to "17.0".
 - Compare values ONLY within the same os_family.';

COMMENT ON COLUMN mobile_specs.lookup_os_versions.release_date IS 
'DEFINITION: The global stable release date of the Major OS.
 AI LOGIC: Use this to flag phones launching with "Outdated Software" (e.g., Phone Launch Date > OS Release Date + 1 Year).';

CREATE INDEX idx_os_versions_family ON mobile_specs.lookup_os_versions(os_family);
CREATE INDEX idx_os_versions_number ON mobile_specs.lookup_os_versions(version_number);

INSERT INTO mobile_specs.lookup_os_versions (os_name, os_family, version_number, release_date, description) VALUES
-- Android Versions
('Android 15', 'Android', 15.0, '2024-10-15', 'Key Features: Private Space, Satellite Connectivity support, Partial Screen Recording, and enhanced battery efficiency tweaks.'),
('Android 14', 'Android', 14.0, '2023-10-04', 'Key Features: Ultra HDR image support, Monochromatic themes, Flash notifications, and non-linear font scaling for accessibility.'),
('Android 13', 'Android', 13.0, '2022-08-15', 'Key Features: Refined Material You design, Per-app language preferences, Clipboard editor overlay, and Photo Picker privacy.'),
('Android 12', 'Android', 12.0, '2021-10-04', 'Key Features: Major "Material You" redesign (color extraction), Privacy Dashboard, and Microphone/Camera usage indicators.'),
('Android 11', 'Android', 11.0, '2020-09-08', 'Key Features: Native Screen Recorder, Chat Bubbles API, One-time permissions, and Smart Home power menu controls.'),

-- iOS Versions
('iOS 18', 'iOS', 18.0, '2024-09-16', 'Key Features: Apple Intelligence integration, RCS messaging support, completely customizable Home Screen layout, and Passwords app.'),
('iOS 17', 'iOS', 17.0, '2023-09-18', 'Key Features: StandBy mode, Contact Posters, NameDrop (AirDrop update), and Interactive Widgets.'),
('iOS 16', 'iOS', 16.0, '2022-09-12', 'Key Features: Lock Screen customization with widgets, Focus Filters, Passkeys support, and Live Activities.'),

-- HarmonyOS
('HarmonyOS 4.0', 'HarmonyOS', 4.0, '2023-08-04', 'Key Features: Ark Engine for improved smoothness, Live Window (dynamic notifications), and interactive playful dials.'),
('HarmonyOS 4.2', 'HarmonyOS', 4.2, '2024-01-18', 'Key Features: Optimization update focusing on faster app launch speeds, smoother animations, and enhanced satellite communication stability.')
ON CONFLICT (os_name) DO NOTHING;

-- UI Skins Lookup
CREATE TABLE mobile_specs.lookup_ui_skins (
    ui_skin_id SERIAL PRIMARY KEY,
    ui_skin_name VARCHAR(50) NOT NULL UNIQUE,
    brand_id INTEGER,  -- Optional: link to brand
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT fk_ui_skin_brand 
        FOREIGN KEY (brand_id) 
        REFERENCES public.brands(brand_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_lookup_ui_skins_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_ui_skins
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_ui_skins
COMMENT ON TABLE mobile_specs.lookup_ui_skins IS 
'ENTITY: Registry of manufacturer-specific user interfaces (Skins) running on top of the base OS.
 EXAMPLES: "One UI 6.1", "HyperOS", "Pixel UI".
 GOVERNANCE: RESTRICTED.
 - VERSIONING RULE:
   - Store MAJOR.MINOR versions only (e.g., "One UI 6.1").
   - Do NOT store patch/build numbers (e.g., "6.1.1").
   - If the UI has no official versioning (e.g., "Pixel UI"), store the marketing name only.
 - AI WARNING:
   - STRICTLY FORBIDDEN: Generic descriptive terms like "Stock Android", "Pure Android", or "Near-Stock".
   - REQUIRED: Always use the OEM''s official branding (e.g., insert "Hello UI", never "Motorola Stock Android").
 - RELATIONSHIP: Referenced by mobile_specs.software (ui_skin_id).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_ui_skins.ui_skin_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_ui_skins.ui_skin_name IS 
'DEFINITION: The official marketing name of the interface version.
 CONSTRAINTS: Globally Unique.
 AI LOGIC: 
 - "Pixel UI": The Gold Standard for "Stock Android" queries.
 - "HyperOS": Distinct from MIUI.
 - "Hello UI": Motorola''s new interface (distinct from old "My UX").';

COMMENT ON COLUMN mobile_specs.lookup_ui_skins.brand_id IS 
'DEFINITION: Foreign Key to the brand that owns this skin.
 AI LOGIC: 
 - Use this to group "Sister Skins" (e.g., ColorOS, Realme UI, and OxygenOS share the same code foundation).';

COMMENT ON COLUMN mobile_specs.lookup_ui_skins.description IS 
'DEFINITION: Contextual details (e.g., "China Exclusive", "Global Version").';

CREATE INDEX idx_ui_skins_brand ON mobile_specs.lookup_ui_skins(brand_id);

INSERT INTO mobile_specs.lookup_ui_skins (ui_skin_name, brand_id, description) VALUES
-- Samsung One UI (Versions)
('One UI 8', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung'), 'Samsung One UI 8 (Android 16)'),
('One UI 7', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung'), 'Samsung One UI 7 (Android 15)'),
('One UI 6.1', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung'), 'Samsung One UI 6.1 (Android 14)'),
('One UI 6', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung'), 'Samsung One UI 6 (Android 14)'),

-- Xiaomi HyperOS (Replaced MIUI)
('HyperOS 3', (SELECT brand_id FROM public.brands WHERE brand_name = 'Xiaomi'), 'Xiaomi HyperOS 3 (latest)'),
('HyperOS 2', (SELECT brand_id FROM public.brands WHERE brand_name = 'Xiaomi'), 'Xiaomi HyperOS 2'),
('HyperOS', (SELECT brand_id FROM public.brands WHERE brand_name = 'Xiaomi'), 'Xiaomi HyperOS 1.0'),
('MIUI 14', (SELECT brand_id FROM public.brands WHERE brand_name = 'Xiaomi'), 'Xiaomi MIUI 14 (older version)'),

-- OnePlus OxygenOS (Versions)
('OxygenOS 16', (SELECT brand_id FROM public.brands WHERE brand_name = 'OnePlus'), 'OnePlus OxygenOS 16 (Android 16)'),
('OxygenOS 15', (SELECT brand_id FROM public.brands WHERE brand_name = 'OnePlus'), 'OnePlus OxygenOS 15 (Android 15)'),
('OxygenOS 14', (SELECT brand_id FROM public.brands WHERE brand_name = 'OnePlus'), 'OnePlus OxygenOS 14 (Android 14)'),

-- OPPO ColorOS (Versions)
('ColorOS 16', (SELECT brand_id FROM public.brands WHERE brand_name = 'OPPO'), 'OPPO ColorOS 16 (latest)'),
('ColorOS 15', (SELECT brand_id FROM public.brands WHERE brand_name = 'OPPO'), 'OPPO ColorOS 15'),
('ColorOS 14', (SELECT brand_id FROM public.brands WHERE brand_name = 'OPPO'), 'OPPO ColorOS 14'),

-- Realme UI (Versions)
('Realme UI 7', (SELECT brand_id FROM public.brands WHERE brand_name = 'Realme'), 'Realme UI 7 (Android 16)'),
('Realme UI 6', (SELECT brand_id FROM public.brands WHERE brand_name = 'Realme'), 'Realme UI 6'),
('Realme UI 5', (SELECT brand_id FROM public.brands WHERE brand_name = 'Realme'), 'Realme UI 5'),

-- Vivo Funtouch OS and OriginOS (Versions)
('OriginOS 6', (SELECT brand_id FROM public.brands WHERE brand_name = 'Vivo'), 'Vivo OriginOS 6 (China market, gaming-focused)'),
('OriginOS 5', (SELECT brand_id FROM public.brands WHERE brand_name = 'Vivo'), 'Vivo OriginOS 5'),
('Funtouch OS 15', (SELECT brand_id FROM public.brands WHERE brand_name = 'Vivo'), 'Vivo Funtouch OS 15 (global market)'),
('Funtouch OS 14', (SELECT brand_id FROM public.brands WHERE brand_name = 'Vivo'), 'Vivo Funtouch OS 14'),

-- Motorola (My UX and Hello UI - CORRECTED)
('Hello UI', (SELECT brand_id FROM public.brands WHERE brand_name = 'Motorola'), 'Motorola Hello UI (latest, near-stock Android, Android 14/15/16)'),
('My UX', (SELECT brand_id FROM public.brands WHERE brand_name = 'Motorola'), 'Motorola My UX (older, near-stock Android)'),

-- Google Pixel UI
('Pixel UI', (SELECT brand_id FROM public.brands WHERE brand_name = 'Google'), 'Google Pixel UI (stock Android with Pixel features)'),

-- Nothing OS (Versions)
('Nothing OS 3', (SELECT brand_id FROM public.brands WHERE brand_name = 'Nothing'), 'Nothing OS 3 (minimalist design)'),
('Nothing OS 2', (SELECT brand_id FROM public.brands WHERE brand_name = 'Nothing'), 'Nothing OS 2'),

-- Apple iOS
('iOS', (SELECT brand_id FROM public.brands WHERE brand_name = 'Apple'), 'Apple iOS (no custom skin)'),

-- IQOO (uses Vivo's OriginOS in China, Funtouch globally)
-- Note: IQOO doesn't have separate UI, uses Vivo's UI

-- Poco (uses Xiaomi's MIUI/HyperOS)
-- Note: Poco uses Xiaomi's UI, no separate skin

-- Stock Android (Generic - no brand)
('Stock Android', NULL, 'Pure Android without manufacturer customization')
ON CONFLICT (ui_skin_name) DO NOTHING;

-- Biometric Types Lookup
CREATE TABLE mobile_specs.lookup_biometric_types (
    biometric_id SERIAL PRIMARY KEY,
    biometric_name VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_biometric_types_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_biometric_types
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_biometric_types
COMMENT ON TABLE mobile_specs.lookup_biometric_types IS 
'ENTITY: Registry of biological authentication hardware and technologies.
 EXAMPLES: "In-display Fingerprint (Ultrasonic)", "Face ID".
 GOVERNANCE: RESTRICTED.
 - CRITICAL DISTINCTION:
   - "Face Unlock" (2D) is convenient but NOT secure (cannot be used for banking).
   - "Face ID" / "3D Face Recognition" IS secure (uses depth mapping/IR).
 - USAGE: Use this to filter phones based on "How do I unlock it?".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_biometric_types.biometric_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_biometric_types.biometric_name IS 
'DEFINITION: The technical marketing name.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "In-display Fingerprint (Ultrasonic)": The Gold Standard (Samsung Flagships). Works with wet fingers/no blinding light.
 - "In-display Fingerprint (Optical)": Standard. Flashes bright light to scan (can be annoying at night).
 - "Side-mounted Fingerprint": Common on Foldables (Z Fold) and Budget phones (LCD screens). Fastest unlocking speed.
 - "Face ID": Apple specific. Implies a notch/pill cutout.';

COMMENT ON COLUMN mobile_specs.lookup_biometric_types.description IS 
'DEFINITION: Technical explanation of the security level.';

INSERT INTO mobile_specs.lookup_biometric_types (biometric_name, description) VALUES
('In-display Fingerprint (Optical)', 'Optical in-display fingerprint sensor'),
('In-display Fingerprint (Ultrasonic)', 'Ultrasonic in-display fingerprint sensor'),
('Side-mounted Fingerprint', 'Fingerprint sensor on power button'),
('Rear-mounted Fingerprint', 'Fingerprint sensor on back panel'),
('Face Unlock', 'Basic 2D face recognition'),
('Face ID', 'Apple 3D Face ID (TrueDepth)'),
('3D Face Recognition', 'Secure 3D face recognition'),
('Iris Scanner', 'Iris scanning authentication'),
('Voice Recognition', 'Voice-based authentication')
ON CONFLICT (biometric_name) DO NOTHING;


-- Unlock Methods Lookup
CREATE TABLE mobile_specs.lookup_unlock_methods (
    unlock_method_id SERIAL PRIMARY KEY,
    method_name VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_unlock_methods_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_unlock_methods
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_unlock_methods
COMMENT ON TABLE mobile_specs.lookup_unlock_methods IS 
'ENTITY: Registry of software-based authentication protocols.
 EXAMPLES: "PIN", "Pattern", "Knock Code".
 GOVERNANCE: SAFE.
 - SCOPE: Covers the "Fallback" or primary software methods used when biometrics fail or aren''t set up.
 - DISTINCTION: Unlike "lookup_biometric_types" (Hardware), this table defines Software capabilities.
 - USAGE: Mostly standard across all phones, but useful for tracking legacy features like "Knock Code".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_unlock_methods.unlock_method_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_unlock_methods.method_name IS 
'DEFINITION: The user-facing name of the security protocol.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Password" (Alphanumeric): The highest security tier (Strong Entropy).
 - "PIN": Medium security.
 - "Pattern": Low security (prone to "smudge attacks").
 - "Knock Code": Legacy feature (LG specific). Useful for historical queries only.’;

COMMENT ON COLUMN mobile_specs.lookup_unlock_methods.description IS 
'DEFINITION: Technical explanation of the authentication mechanism.';

INSERT INTO mobile_specs.lookup_unlock_methods (method_name, description) VALUES
('PIN', 'Numeric PIN code'),
('Pattern', 'Screen unlock pattern'),
('Password', 'Alphanumeric password'),
('Biometric', 'Fingerprint or face unlock'),
('Knock Code', 'LG Knock Code unlock'),
('Swipe', 'Simple swipe to unlock (no security)')
ON CONFLICT (method_name) DO NOTHING;

-- Security Features Lookup
CREATE TABLE mobile_specs.lookup_security_features (
    security_feature_id SERIAL PRIMARY KEY,
    feature_name VARCHAR(100) NOT NULL UNIQUE,
    brand_id INTEGER,  -- Optional: brand-specific features
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT fk_security_feature_brand 
        FOREIGN KEY (brand_id) 
        REFERENCES public.brands(brand_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_lookup_security_features_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_security_features
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_security_features
COMMENT ON TABLE mobile_specs.lookup_security_features IS 
'ENTITY: Registry of security hardening features (Hardware Chips & Software Suites).
 EXAMPLES: "Titan M2", "Knox Vault".
 GOVERNANCE: RESTRICTED.
 - AI LOGIC: 
   - CRITICAL: Distinguish between SOFTWARE security (App Lock) and HARDWARE security (Titan M2, Secure Enclave).
   - "Hardware Security" is a mandatory requirement for users asking about "Crypto Wallets" or "High-Security Banking".
   - "Samsung Knox" is a platform, but "Knox Vault" is the physical hardware isolation (Flagship only).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_security_features.security_feature_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_security_features.feature_name IS 
'DEFINITION: The technical marketing name.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Titan M2": Google Pixel exclusive. Highest rated for OS integrity.
 - "Secure Enclave": Apple exclusive.
 - "Knox Vault": Distinct from standard Knox. Look for this on S-series/Z-series.
 - "Private Space": The new Android 15 standard for hiding apps (replaces generic "App Lock").';

COMMENT ON COLUMN mobile_specs.lookup_security_features.brand_id IS 
'DEFINITION: Foreign Key to the brand.
 AI LOGIC: If NULL, the feature is generic (e.g., standard Android encryption).';

CREATE INDEX idx_security_features_brand ON mobile_specs.lookup_security_features(brand_id);

INSERT INTO mobile_specs.lookup_security_features (feature_name, brand_id, description) VALUES
-- Samsung Security
('Samsung Knox', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung'), 'Samsung Knox security platform'),
('Knox Vault', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung'), 'Hardware-based Knox Vault (flagship only)'),
('Secure Folder', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung'), 'Encrypted secure folder'),
('Samsung Knox Guard', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung'), 'Knox Guard device protection'),

-- Google Security
('Titan M2 Security Chip', (SELECT brand_id FROM public.brands WHERE brand_name = 'Google'), 'Google Titan M2 security coprocessor'),
('Tensor Security Core', (SELECT brand_id FROM public.brands WHERE brand_name = 'Google'), 'Tensor security core'),

-- Apple Security
('Secure Enclave', (SELECT brand_id FROM public.brands WHERE brand_name = 'Apple'), 'Apple Secure Enclave coprocessor'),

-- Generic Security Features
('App Lock', NULL, 'Application lock/privacy protection'),
(‘Secure Safe’, NULL, ‘Encrypted secure folder’),
('Private Space', NULL, 'Private/hidden space for apps'),
('Encryption', NULL, 'Full device encryption'),
('Secure Boot', NULL, 'Verified boot process'),
('Hardware Security Module', NULL, 'Dedicated hardware security chip'),
('VPN Support', NULL, 'Built-in VPN support'),
('Two-Factor Authentication', NULL, '2FA support')
ON CONFLICT (feature_name) DO NOTHING;

-- Step 17.2: MAIN OS AND SECURITY TABLE

CREATE TABLE mobile_specs.os_and_security (
    os_security_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL UNIQUE,
    
    -- Operating System (FK to lookup)
    os_id INTEGER,
    ui_skin_id INTEGER,
    
    -- Update Support
    os_update_years SMALLINT NOT NULL DEFAULT 0,  -- Years of major OS updates
    security_update_years SMALLINT,  -- Years of security patches
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_os_security_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_os_security_os 
        FOREIGN KEY (os_id) 
        REFERENCES mobile_specs.lookup_os_versions(os_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_os_security_ui 
        FOREIGN KEY (ui_skin_id) 
        REFERENCES mobile_specs.lookup_ui_skins(ui_skin_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    -- Constraints
    CONSTRAINT chk_os_update_years CHECK (os_update_years >= 0 AND os_update_years <= 10),
    CONSTRAINT chk_security_update_years CHECK (security_update_years >= 0 AND security_update_years <= 10)
);

-- Trigger
CREATE TRIGGER set_os_security_timestamp
    BEFORE UPDATE ON mobile_specs.os_and_security
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.os_and_security
COMMENT ON TABLE mobile_specs.os_and_security IS 
'ENTITY: The central definition of a phone''s software identity and update promise.
 RELATIONSHIP: One-to-One (One Phone has exactly one Software Policy).
 GOVERNANCE: CRITICAL.
 - CORE METRIC: "Software Longevity".
 - AI LOGIC: 
   - Defines the value proposition of the device over time.
   - Use this to calculate "Cost per Update" for Indian consumers.
   - Example: "Phone A (₹15,000) gets 2 updates vs Phone B (₹30,000) gets 4 updates".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.os_and_security.os_security_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.os_and_security.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.
 CONSTRAINTS: Unique (One policy per phone).';

COMMENT ON COLUMN mobile_specs.os_and_security.os_id IS 
'DEFINITION: The "Out-of-the-Box" Operating System version.
 AI LOGIC: This is the starting point for all update calculations.';

COMMENT ON COLUMN mobile_specs.os_and_security.ui_skin_id IS 
'DEFINITION: The specific user interface overlay (e.g., One UI 6.1).
 AI LOGIC: Defines the "User Experience" and available software features.';

COMMENT ON COLUMN mobile_specs.os_and_security.os_update_years IS 
'DEFINITION: The manufacturer''s guaranteed number of MAJOR OS updates.
 AI LOGIC:
 - os_update_years represents the COUNT of guaranteed major OS upgrades.
 - Final OS Version should be calculated by sequential version increments.
 - Example: Launch OS = Android 14, os_update_years = 4 -> Final OS ≈ Android 18.
 - ALWAYS validate against brand policy exceptions.';

COMMENT ON COLUMN mobile_specs.os_and_security.security_update_years IS 
'DEFINITION: The manufacturer''s guaranteed number of SECURITY PATCH years.
 AI LOGIC: 
 - Almost always >= os_update_years.
 - A phone is "Safe to use" as long as this number has not expired, even if it stops getting new Android versions.';

-- Indexes
CREATE INDEX idx_os_security_model ON mobile_specs.os_and_security(model_id);
CREATE INDEX idx_os_security_os ON mobile_specs.os_and_security(os_id);
CREATE INDEX idx_os_security_ui ON mobile_specs.os_and_security(ui_skin_id);
CREATE INDEX idx_os_security_os_updates ON mobile_specs.os_and_security(os_update_years);
CREATE INDEX idx_os_security_sec_updates ON mobile_specs.os_and_security(security_update_years);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('os_and_security', 'lookup_os_versions', 'lookup_ui_skins', 
                     'lookup_biometric_types', 'lookup_unlock_methods', 'lookup_security_features',
                     'phone_biometrics', 'phone_unlock_methods', 'phone_security_features')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;

-- Step 17.3: JUNCTION TABLES

-- Phone to Biometrics (Many-to-Many)
CREATE TABLE mobile_specs.phone_biometrics (
    model_id INTEGER NOT NULL,
    biometric_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, biometric_id),
    
    CONSTRAINT fk_phone_biometric_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_biometric_type 
        FOREIGN KEY (biometric_id) 
        REFERENCES mobile_specs.lookup_biometric_types(biometric_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_biometrics_timestamp
    BEFORE UPDATE ON mobile_specs.phone_biometrics
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_biometrics
COMMENT ON TABLE mobile_specs.phone_biometrics IS 
'ENTITY: Junction table linking specific phones to their supported biometric hardware.
 RELATIONSHIP: Many-to-Many (One Phone <-> Many Biometrics).
 EXAMPLES: "Pixel 8" <-> "In-display Fingerprint (Optical)" AND "Face Unlock".
 GOVERNANCE: SAFE.
 - USAGE: The source of truth for "How can I unlock this phone?".
 - AI LOGIC: 
   - Check here to confirm if a phone has *both* Face Unlock and Fingerprint (common user requirement).
   - Use this to filter out phones that lack specific preferences (e.g., "Show me phones with Side-mounted fingerprint only").';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_biometrics.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_biometrics.biometric_id IS 
'DEFINITION: Foreign Key to the specific biometric technology.
 AI LOGIC: 
 - Resolves to the "biometric_name" in the lookup table.
 - Distinguishes between high-security (Ultrasonic/3D Face) and convenience-only (Optical/2D Face) methods.';

CREATE INDEX idx_phone_biometrics_model ON mobile_specs.phone_biometrics(model_id);
CREATE INDEX idx_phone_biometrics_type ON mobile_specs.phone_biometrics(biometric_id);

-- Phone to Unlock Methods (Many-to-Many)
CREATE TABLE mobile_specs.phone_unlock_methods (
    model_id INTEGER NOT NULL,
    unlock_method_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, unlock_method_id),
    
    CONSTRAINT fk_phone_unlock_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_unlock_method 
        FOREIGN KEY (unlock_method_id) 
        REFERENCES mobile_specs.lookup_unlock_methods(unlock_method_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_unlock_methods_timestamp
    BEFORE UPDATE ON mobile_specs.phone_unlock_methods
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_unlock_methods
COMMENT ON TABLE mobile_specs.phone_unlock_methods IS 
'ENTITY: Junction table associating phones with supported SOFTWARE authentication methods.
 RELATIONSHIP: Many-to-Many.
 EXAMPLES: "Pixel 8" <-> "PIN", "Pattern", "Password".
 GOVERNANCE: SAFE.
 - CONTEXT: Most modern phones support PIN/Pattern/Password by default.
 - AI LOGIC: 
   - Useful for identifying legacy or brand-specific software features (e.g., "Knock Code" on old LG phones).
   - Serves as the "Fallback Layer" definition if biometrics fail.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_unlock_methods.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_unlock_methods.unlock_method_id IS 
'DEFINITION: Foreign Key to the software unlock protocol.
 AI LOGIC: 
 - Distinguish strictly from HARDWARE biometrics.’; 

CREATE INDEX idx_phone_unlock_model ON mobile_specs.phone_unlock_methods(model_id);
CREATE INDEX idx_phone_unlock_method ON mobile_specs.phone_unlock_methods(unlock_method_id);

-- Phone to Security Features (Many-to-Many)
CREATE TABLE mobile_specs.phone_security_features (
    model_id INTEGER NOT NULL,
    security_feature_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, security_feature_id),
    
    CONSTRAINT fk_phone_security_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_security_feature 
        FOREIGN KEY (security_feature_id) 
        REFERENCES mobile_specs.lookup_security_features(security_feature_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_security_features_timestamp
    BEFORE UPDATE ON mobile_specs.phone_security_features
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_security_features
COMMENT ON TABLE mobile_specs.phone_security_features IS 
'ENTITY: Junction table linking phones to specific security hardening technologies.
 RELATIONSHIP: Many-to-Many.
 EXAMPLES: "Samsung S24" <-> "Knox Vault" AND "Secure Folder".
 GOVERNANCE: SAFE.
 - CRITICAL CONTEXT: 
   - This table answers "Is it safe for banking/crypto?".
   - Presence of "Hardware Security Module" (Titan M2, Secure Enclave) = High Trust Score.
   - Distinguish from Biometrics (which are for access) vs Security Features (which are for data protection).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_security_features.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_security_features.security_feature_id IS 
'DEFINITION: Foreign Key to the security technology.
 AI LOGIC: 
 - Use this to find phones with "Private Space" (Android 15+) or brand-specific vaults.
 - Essential for corporate/enterprise users requiring "Knox" or similar certifications.';

CREATE INDEX idx_phone_security_model ON mobile_specs.phone_security_features(model_id);
CREATE INDEX idx_phone_security_feature ON mobile_specs.phone_security_features(security_feature_id);


-- Step 18: Certifications table
-- Step 18.1: LOOKUP TABLES FOR CERTIFICATIONS

-- IP Ratings Lookup
CREATE TABLE mobile_specs.lookup_ip_ratings (
    ip_rating_id SERIAL PRIMARY KEY,
    dust_protection SMALLINT NULL,  -- First digit (0-6)
    water_protection SMALLINT NULL,  -- Second digit (0-9)
    has_k_rating BOOLEAN NOT NULL DEFAULT FALSE,
    rating_name VARCHAR(10) NOT NULL UNIQUE,  -- "IP68", "IP69"
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT chk_dust_protection CHECK (dust_protection BETWEEN 0 AND 6 OR dust_protection IS NULL),
    CONSTRAINT chk_water_protection CHECK (water_protection BETWEEN 0 AND 9 OR water_protection IS NULL),
    CONSTRAINT chk_k_rating_consistency CHECK ((rating_name LIKE '%K' AND has_k_rating = TRUE) OR (rating_name NOT LIKE '%K' AND has_k_rating = FALSE)),
    CONSTRAINT chk_ip_rating_format CHECK (rating_name ~ '^IP(X|[0-6])(X|[0-9])K?$'),
    CONSTRAINT chk_x_means_null CHECK (
    (
        (SUBSTRING(rating_name FROM 3 FOR 1) = 'X' AND dust_protection IS NULL)
         OR
        (SUBSTRING(rating_name FROM 3 FOR 1) <> 'X' AND dust_protection IS NOT NULL)
    )
    AND
    (
        (SUBSTRING(rating_name FROM 4 FOR 1) = 'X' AND water_protection IS NULL)
        OR
        (SUBSTRING(rating_name FROM 4 FOR 1) <> 'X' AND water_protection IS NOT NULL)
    )
)
);

-- Trigger
CREATE TRIGGER set_lookup_ip_ratings_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_ip_ratings
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_ip_ratings
COMMENT ON TABLE mobile_specs.lookup_ip_ratings IS 
'ENTITY: Registry of Ingress Protection (IP) codes defining dust and water resistance.
 EXAMPLES: "IP68", "IPX4", "IP69K".
 GOVERNANCE: HIGHLY FRAGILE (STRICT VALIDATION).
 - CRITICAL INTEGRITY RULES:
   1. The "rating_name" string MUST match the numeric columns exactly.
   2. If digit is "X" in name -> Column MUST be NULL.
   3. If digit is Number in name -> Column MUST be that Number.
   4. "K" suffix implies High Temperature/Pressure (Steam Jet) resistance.
 - AI USAGE: 
   - Use numeric columns ("water_protection") for comparisons (e.g., 8 > 7).
   - Do NOT compare strings lexicographically.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_ip_ratings.ip_rating_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_ip_ratings.dust_protection IS 
'DEFINITION: The first digit (Solids protection). Scale 0-6.
 CONSTRAINTS: 
 - NULL implies "X" (Not rated/Untested).
 - 6 = Dust Tight (Highest standard for consumers).
 - 5 = Dust Protected (Some ingress allowed).';

COMMENT ON COLUMN mobile_specs.lookup_ip_ratings.water_protection IS 
'DEFINITION: The second digit (Liquids protection). Scale 0-9.
 CONSTRAINTS: 
 - NULL implies "X" (Not rated).
 - 7 = Immersion up to 1m.
 - 8 = Immersion beyond 1m (Standard Flagship rating).
 - 9 = High-pressure jets (Rare in phones, common in rugged devices).';

COMMENT ON COLUMN mobile_specs.lookup_ip_ratings.has_k_rating IS 
'DEFINITION: Boolean flag for the "K" suffix (e.g., IP69K).
 CONSTRAINT: Must be TRUE if and only if "rating_name" ends in "K".
 AI LOGIC: "IP69K" indicates resistance to steam-jet cleaning. Usually found only in specialized rugged phones (e.g., Ulefone, CAT).';

COMMENT ON COLUMN mobile_specs.lookup_ip_ratings.rating_name IS 
'DEFINITION: The standard code string.
 FORMAT: "^IP(X|[0-6])(X|[0-9])K?$".
 EXAMPLES: "IP68", "IP54", "IPX8".
 CRITICAL WARNING: 
 - You CANNOT insert "IP68" and leave "dust_protection" NULL. The constraint "chk_x_means_null" will fail.
 - You CANNOT insert "IPX7" and set "dust_protection" to 0. It must be NULL.';

CREATE INDEX idx_ip_ratings_dust ON mobile_specs.lookup_ip_ratings(dust_protection);
CREATE INDEX idx_ip_ratings_water ON mobile_specs.lookup_ip_ratings(water_protection);

INSERT INTO mobile_specs.lookup_ip_ratings (dust_protection, water_protection, has_k_rating, rating_name, description) VALUES
-- Common IP Ratings
(5, 3, FALSE, 'IP53', 'Limited dust ingress protection, spray water resistant'),
(5, 4, FALSE, 'IP54', 'Limited dust ingress protection, splash water resistant'),
(6, 4, FALSE, 'IP64', 'Dust tight, splash water resistant'),
(6, 7, FALSE, 'IP67', 'Dust tight, water resistant (immersible up to 1m for 30 mins)'),
(6, 8, FALSE, 'IP68', 'Dust tight, water resistant (immersible up to 1.5m for 30 mins)'),
(6, 9, FALSE, 'IP69', 'Dust tight, protected against high-pressure, high-temperature water jets'),
(NULL, 8, FALSE, 'IPX8', 'Dust not tested, water immersion'),
(4, NULL, FALSE, 'IP4X', 'Object protection, water not tested'),
(6, 8, TRUE, 'IP68K', 'IP68 with high-pressure water jets'),
(6, 9, TRUE, 'IP69K', 'High-pressure, high-temperature water jets')
ON CONFLICT (rating_name) DO NOTHING;

-- Widevine Levels Lookup
CREATE TABLE mobile_specs.lookup_widevine_levels (
    widevine_level_id SERIAL PRIMARY KEY,
    level_name VARCHAR(5) NOT NULL UNIQUE,  -- "L1", "L2", "L3"
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT chk_widevine_level CHECK (level_name IN ('L1', 'L2', 'L3'))
);

-- Trigger
CREATE TRIGGER set_lookup_widevine_levels_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_widevine_levels
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_widevine_levels
COMMENT ON TABLE mobile_specs.lookup_widevine_levels IS 
'ENTITY: Registry of Google Widevine DRM security levels.
 EXAMPLES: "L1" (Good), "L3" (Bad).
 GOVERNANCE: RESTRICTED.
 - CRITICAL IMPACT: 
   - Determines if the phone can stream Netflix/Prime Video/Disney+ in HD (720p/1080p/4K).
   - "L1" is MANDATORY for any phone costing above ₹15,000.
   - "L3" restricts streaming to 480p (Standard Definition), regardless of screen resolution.
 - AI USAGE: 
   - If a user complains about "low quality video" on streaming apps, check this table first.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_widevine_levels.widevine_level_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_widevine_levels.level_name IS 
'DEFINITION: The official security level code.
 CONSTRAINTS: CHECK (level_name IN (''L1'', ''L2'', ''L3'')).
 AI LOGIC: 
 - "L1": Hardware-backed security. Supports HD/HDR streaming.
 - "L3": Software-only security. Capped at 480p (SD). Common in cheap tablets or phones with unlocked bootloaders.';

COMMENT ON COLUMN mobile_specs.lookup_widevine_levels.description IS 
'DEFINITION: Technical explanation of the streaming resolution cap.';

INSERT INTO mobile_specs.lookup_widevine_levels (level_name, description) VALUES
('L1', 'Widevine L1 - Hardware-based DRM, supports HD/FHD streaming'),
('L2', 'Widevine L2 - Limited to 540p streaming'),
('L3', 'Widevine L3 - Software-based DRM, limited to SD quality (480p)')
ON CONFLICT (level_name) DO NOTHING;

-- Video Certifications Lookup
CREATE TABLE mobile_specs.lookup_video_certifications (
    video_cert_id SERIAL PRIMARY KEY,
    certification_name VARCHAR(100) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_video_certifications_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_video_certifications
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_video_certifications
COMMENT ON TABLE mobile_specs.lookup_video_certifications IS 
'ENTITY: Registry of third-party quality validations for Display and Streaming.
 EXAMPLES: "Dolby Vision Certified", "TÜV Rheinland Low Blue Light", "Netflix HDR".
 GOVERNANCE: RESTRICTED.
 - NON-IMPLICATION RULE:
   - Presence of one certification does NOT imply the presence of another.
   - Example: A phone can support "HDR10+" but lack "Netflix HDR" certification.
   - Each certification must be explicitly listed and verified.
 - AI USAGE: 
   - "Best phone for eyes": Prioritize "TÜV Rheinland" or "SGS Eye Care" certifications.
   - "Best for movies": Check for both specific HDR formats (Dolby/HDR10+) AND specific app certifications (Netflix/Prime).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_video_certifications.video_cert_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_video_certifications.certification_name IS 
'DEFINITION: The official certification label.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Dolby Vision": Dynamic HDR format with per-scene metadata. Widely supported by Netflix and Apple TV+.
 - "HDR10+": Open dynamic HDR standard. Widely used by Amazon Prime Video and Samsung devices.
 - "TÜV Rheinland...": Health-focused certifications (Blue light, Flicker-free).
 - STREAMING vs HARDWARE:
   - Streaming certifications (e.g., "Netflix HDR", "Prime HD") REQUIRE Widevine L1.
   - Display health certifications (TÜV, SGS) are INDEPENDENT of DRM level.';

COMMENT ON COLUMN mobile_specs.lookup_video_certifications.description IS 
'DEFINITION: Technical explanation of what the seal guarantees (e.g., "Hardware-level blue light reduction").';

INSERT INTO mobile_specs.lookup_video_certifications (certification_name, description) VALUES
-- HDR Certifications
('HDR10+ Certified', 'HDR10+ certification for enhanced dynamic range'),
('Dolby Vision Certified', 'Dolby Vision certification for premium HDR'),
('DisplayHDR 400', 'VESA DisplayHDR 400 certification'),
('DisplayHDR 600', 'VESA DisplayHDR 600 certification'),
('DisplayHDR 1000', 'VESA DisplayHDR 1000 certification'),

-- TÜV Rheinland Display Certifications
('TÜV Rheinland Low Blue Light', 'TÜV Rheinland Low Blue Light (Hardware Solution) certification'),
('TÜV Rheinland Flicker Free', 'TÜV Rheinland Flicker Free display certification'),
('TÜV Rheinland Circadian Friendly', 'TÜV Rheinland Circadian Friendly certification'),
('TÜV Rheinland Eye Comfort', 'TÜV Rheinland Eye Comfort certification'),

-- Netflix Certifications
('Netflix HD', 'Netflix HD streaming certification'),
('Netflix HDR', 'Netflix HDR streaming certification'),

-- Other Video Certifications
('Amazon Prime Video HD', 'Amazon Prime Video HD certification'),
('YouTube HDR', 'YouTube HDR playback support'),
('SGS Eye Care Display', 'SGS Eye Care Display certification')
ON CONFLICT (certification_name) DO NOTHING;

-- Audio Certifications Lookup
CREATE TABLE mobile_specs.lookup_audio_certifications (
    audio_cert_id SERIAL PRIMARY KEY,
    certification_name VARCHAR(100) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_audio_certifications_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_audio_certifications
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_audio_certifications
COMMENT ON TABLE mobile_specs.lookup_audio_certifications IS 
'ENTITY: Registry of third-party audio quality standards and tuning partnerships.
 EXAMPLES: "Dolby Atmos Certified", "Hi-Res Audio Wireless", "JBL Tuned".
 GOVERNANCE: RESTRICTED.
 - CRITICAL DISTINCTION: 
   - "Hi-Res Audio" (Wired) != "Hi-Res Audio Wireless" (Bluetooth codecs like LDAC/LHDC).
   - "JBL Tuned" / "Harman Kardon" implies a partnership for speaker EQ, not necessarily a codec support.
 - AI USAGE: 
   - "Best phone for music": Prioritize "Hi-Res Audio" and "Snapdragon Sound".
   - "Best for movies": Prioritize "Dolby Atmos" and "Spatial Audio".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_audio_certifications.audio_cert_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_audio_certifications.certification_name IS 
'DEFINITION: The official certification label.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Dolby Atmos": Industry standard for immersive movie audio.
 - "Hi-Res Audio": Technical standard for >CD quality (24-bit/96kHz).
 - "Snapdragon Sound": Qualcomm suite optimizing latency and quality (requires compatible earbuds).
 - "Spatial Audio": General term (Apple/Google), distinct from "Dolby Atmos" (Proprietary).';

COMMENT ON COLUMN mobile_specs.lookup_audio_certifications.description IS 
'DEFINITION: Technical explanation of the standard (e.g., "Supports 24-bit/192kHz playback").';

INSERT INTO mobile_specs.lookup_audio_certifications (certification_name, description) VALUES
-- Dolby Certifications
('Dolby Atmos Certified', 'Dolby Atmos spatial audio certification'),
('Dolby Digital Plus', 'Dolby Digital Plus audio certification'),

-- Hi-Res Audio
('Hi-Res Audio Certified', 'Hi-Res Audio certification (24-bit/96kHz+)'),
('Hi-Res Audio Wireless', 'Hi-Res Audio Wireless certification (LDAC/aptX HD)'),

-- Snapdragon Sound
('Qualcomm Snapdragon Sound', 'Qualcomm Snapdragon Sound certification'),

-- Spatial Audio
('Spatial Audio Support', 'Spatial audio playback support'),
('360 Reality Audio', 'Sony 360 Reality Audio certification'),

-- Other Audio Certifications
('DTS:X Certified', 'DTS:X immersive audio certification'),
('THX Certified', 'THX audio certification'),
('JBL Tuned', 'JBL tuned audio system')
ON CONFLICT (certification_name) DO NOTHING;

-- Step 18.2: MAIN CERTIFICATIONS TABLE

CREATE TABLE mobile_specs.certifications (
    certification_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL UNIQUE,
    
    -- SAR Values
    sar_head DECIMAL(3,2),  -- W/kg (e.g., 0.99, 1.23)
    sar_body DECIMAL(3,2),  -- W/kg (e.g., 0.85, 1.15)
    
    -- Widevine DRM
    widevine_support BOOLEAN DEFAULT FALSE,
    widevine_level_id INTEGER,    -- FK to widevine levels (only if widevine_support = TRUE)
    
    -- BIS Certification (India)
    bis_certification BOOLEAN DEFAULT FALSE,
    
    -- Other Certifications (free-form)
    other_certifications TEXT,
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_certifications_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_certifications_widevine 
        FOREIGN KEY (widevine_level_id) 
        REFERENCES mobile_specs.lookup_widevine_levels(widevine_level_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    -- Constraints
    CONSTRAINT chk_sar_head CHECK (sar_head IS NULL OR (sar_head >= 0 AND sar_head <= 9.99)),
    CONSTRAINT chk_sar_body CHECK (sar_body IS NULL OR (sar_body >= 0 AND sar_body <= 9.99)),    
    -- Business logic: widevine_level_id should only be set if widevine_support = TRUE
    CONSTRAINT chk_widevine_logic CHECK (
        (widevine_support = FALSE AND widevine_level_id IS NULL) OR
        (widevine_support = TRUE)
    )
);

-- Trigger
CREATE TRIGGER set_certifications_timestamp
    BEFORE UPDATE ON mobile_specs.certifications
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.certifications
COMMENT ON TABLE mobile_specs.certifications IS 
'ENTITY: Central registry for Regulatory Compliance, Radiation Safety (SAR), and DRM Licensing.
 RELATIONSHIP: One-to-One (One Phone has exactly one Compliance Profile).
 GOVERNANCE: CRITICAL (LEGAL/HEALTH).
 - CORE METRICS: 
   - SAR (Specific Absorption Rate): Critical for health queries ("Is this phone safe?").
   - BIS (Bureau of Indian Standards): Mandatory for selling in India.
   - Widevine: Determines streaming quality legality.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.certifications.certification_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.certifications.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.
 CONSTRAINTS: Unique.';

COMMENT ON COLUMN mobile_specs.certifications.sar_head IS 
'DEFINITION: Radiation absorbed by the head during a call (W/kg).
 CONTEXT: India Limit = 1.6 W/kg.
 AI LOGIC: 
 - If value > 1.6, the phone is ILLEGAL to sell in India.
 - Lower is generally perceived as "safer" by anxious users, though all compliant phones are safe.
 - USAGE: "Which phone has lower radiation?" compares this value.';

COMMENT ON COLUMN mobile_specs.certifications.sar_body IS 
'DEFINITION: Radiation absorbed by the body when phone is in pocket (W/kg).
 CONTEXT: India Limit = 1.6 W/kg.';

COMMENT ON COLUMN mobile_specs.certifications.widevine_support IS 
'DEFINITION: Boolean flag indicating if any DRM is present.
 CONSTRAINT: Controls the "widevine_level_id" column via "chk_widevine_logic".';

COMMENT ON COLUMN mobile_specs.certifications.widevine_level_id IS 
'DEFINITION: The specific DRM security level (L1/L2/L3).
 AI LOGIC: 
 - Linked to "lookup_widevine_levels".
 - If NULL but widevine_support=TRUE, implies "Unknown Level" (likely L1 for flagships, L3 for unknown imports).';

COMMENT ON COLUMN mobile_specs.certifications.bis_certification IS 
'DEFINITION: Boolean flag for Bureau of Indian Standards (BIS) approval.
 AI LOGIC: 
 - TRUE = Officially launched/legal in India.
 - FALSE = "Grey Market" import or unreleased global unit.
 - CRITICAL warning for warranty queries ("Does my imported Pixel have warranty?").';

COMMENT ON COLUMN mobile_specs.certifications.other_certifications IS 
'DEFINITION: Free-text field for miscellaneous seals (e.g., "Energy Star", "RoHS").';

-- Indexes
CREATE INDEX idx_certifications_model ON mobile_specs.certifications(model_id);
CREATE INDEX idx_certifications_widevine_support ON mobile_specs.certifications(widevine_support);
CREATE INDEX idx_certifications_widevine_level ON mobile_specs.certifications(widevine_level_id);
CREATE INDEX idx_certifications_bis ON mobile_specs.certifications(bis_certification);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('certifications', 'lookup_ip_ratings', 'lookup_widevine_levels', 
                     'lookup_video_certifications', 'lookup_audio_certifications',
                     'phone_ip_ratings', 'phone_video_certifications', 'phone_audio_certifications')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;

-- Step 18.3: JUNCTION TABLES

-- Phone to IP Ratings (Many-to-Many)
CREATE TABLE mobile_specs.phone_ip_ratings (
    model_id INTEGER NOT NULL,
    ip_rating_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, ip_rating_id),
    
    CONSTRAINT fk_phone_ip_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_ip_rating 
        FOREIGN KEY (ip_rating_id) 
        REFERENCES mobile_specs.lookup_ip_ratings(ip_rating_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_ip_ratings_timestamp
    BEFORE UPDATE ON mobile_specs.phone_ip_ratings
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_ip_ratings
COMMENT ON TABLE mobile_specs.phone_ip_ratings IS 
'ENTITY: Junction table associating specific phones with their Ingress Protection (IP) ratings.
 RELATIONSHIP: Many-to-Many.
 EXAMPLES: "Sony Xperia 1 V" <-> "IP65" AND "IP68".
 GOVERNANCE: SAFE.
 - CONTEXT: 
   - Most phones have a single rating (e.g., "IP68").
   - Some rugged or specialized phones (like Sony) explicitly list TWO ratings (IP65 for jets + IP68 for submersion) because one does not technically imply the other.
 - AI USAGE: 
   - Source of truth for "Is it waterproof?".
   - If multiple ratings exist for one phone, report the highest "Water" digit (second digit) for swimming queries.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_ip_ratings.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_ip_ratings.ip_rating_id IS 
'DEFINITION: Foreign Key to the standardized IP code.
 AI LOGIC: 
 - Resolves to the specific definition (e.g., "Immersion > 1m").
 - Use the linked "water_protection" integer for sorting results by durability.';

CREATE INDEX idx_phone_ip_model ON mobile_specs.phone_ip_ratings(model_id);
CREATE INDEX idx_phone_ip_rating ON mobile_specs.phone_ip_ratings(ip_rating_id);

-- Phone to Video Certifications (Many-to-Many)
CREATE TABLE mobile_specs.phone_video_certifications (
    model_id INTEGER NOT NULL,
    video_cert_id INTEGER NOT NULL,
    
    PRIMARY KEY (model_id, video_cert_id),
    
    CONSTRAINT fk_phone_video_cert_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_video_cert_cert 
        FOREIGN KEY (video_cert_id) 
        REFERENCES mobile_specs.lookup_video_certifications(video_cert_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- TABLE: mobile_specs.phone_video_certifications
COMMENT ON TABLE mobile_specs.phone_video_certifications IS 
'ENTITY: Junction table linking phones to valid third-party Display and Streaming certifications.
 RELATIONSHIP: Many-to-Many.
 EXAMPLES: "iPhone 15 Pro" <-> "Dolby Vision" AND "Netflix HDR".
 GOVERNANCE: SAFE.
 - DATA TRUTH: 
   - A row exists here ONLY if the phone has the official license.
   - Absence of a row means the feature is unsupported, even if the hardware is capable (common in Custom ROMs or uncertified imports).
 - AI USAGE: 
   - Use this to filter "Best phones for Movie Watching".
   - STRICTLY differentiate between "HDR10+" (Samsung ecosystem) and "Dolby Vision" (Apple/Netflix ecosystem).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_video_certifications.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_video_certifications.video_cert_id IS 
'DEFINITION: Foreign Key to the certification definition.
 AI LOGIC: 
 - Resolves to the specific standard (e.g., "TÜV Rheinland Low Blue Light").
 - Check this ID to confirm if "Eye Protection" features are hardware-verified or just software filters.';

CREATE INDEX idx_phone_video_cert_model ON mobile_specs.phone_video_certifications(model_id);
CREATE INDEX idx_phone_video_cert_cert ON mobile_specs.phone_video_certifications(video_cert_id);

-- Phone to Audio Certifications (Many-to-Many)
CREATE TABLE mobile_specs.phone_audio_certifications (
    model_id INTEGER NOT NULL,
    audio_cert_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, audio_cert_id),
    
    CONSTRAINT fk_phone_audio_cert_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_audio_cert_cert 
        FOREIGN KEY (audio_cert_id) 
        REFERENCES mobile_specs.lookup_audio_certifications(audio_cert_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_audio_certifications_timestamp
    BEFORE UPDATE ON mobile_specs.phone_audio_certifications
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_audio_certifications
COMMENT ON TABLE mobile_specs.phone_audio_certifications IS 
'ENTITY: Junction table linking phones to official Audio quality standards and partnerships.
 RELATIONSHIP: Many-to-Many.
 EXAMPLES: "Sony Xperia 1 V" <-> "Hi-Res Audio" AND "LDAC" AND "360 Reality Audio".
 GOVERNANCE: SAFE.
 - CONTEXT: 
   - Presence here implies OFFICIAL LICENSING. 
   - Many phones claim "High Quality Audio", but only those listed here pass specific lab tests (e.g., Hi-Res requires > 40kHz freq response).
 - AI USAGE: 
   - "Best phone for Audiophiles": Must have "Hi-Res Audio" (Wired) AND "Hi-Res Audio Wireless".
   - "Best for Gaming Audio": Prioritize "Snapdragon Sound" (Low Latency).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_audio_certifications.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_audio_certifications.audio_cert_id IS 
'DEFINITION: Foreign Key to the audio standard.
 AI LOGIC: 
 - Resolves to the technical definition.
 - Use this to differentiate between "Sound Tuning" (e.g., JBL/Harman partnership) and "Technical Codec Support" (e.g., LDAC/AptX HD).';

CREATE INDEX idx_phone_audio_cert_model ON mobile_specs.phone_audio_certifications(model_id);
CREATE INDEX idx_phone_audio_cert_cert ON mobile_specs.phone_audio_certifications(audio_cert_id);


-- Step 19: AI features
-- Step 19.1 LOOKUP TABLES FOR AI FEATURES

-- Proprietary AI Systems Lookup
CREATE TABLE mobile_specs.lookup_ai_systems (
    ai_system_id SERIAL PRIMARY KEY,
    system_name VARCHAR(50) NOT NULL UNIQUE,
    brand_id INTEGER,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT fk_ai_system_brand 
        FOREIGN KEY (brand_id) 
        REFERENCES public.brands(brand_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_lookup_ai_systems_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_ai_systems
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_ai_systems
COMMENT ON TABLE mobile_specs.lookup_ai_systems IS 
'ENTITY: Registry of brand-specific Artificial Intelligence branding suites.
 EXAMPLES: "Galaxy AI" (Samsung), "Apple Intelligence" (Apple), "Gemini Nano" (Google).
 GOVERNANCE: RESTRICTED.
 - CRITICAL CONTEXT: 
   - This table tracks the MARKETING UMBRELLA, not the specific tools (like "Magic Eraser").
   - Presence of a system here implies the phone has the NPU hardware to run at least some models on-device.
 - AI USAGE: 
   - Use this to group features: "Show me all phones with Galaxy AI".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_ai_systems.ai_system_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_ai_systems.system_name IS 
'DEFINITION: The official marketing name of the AI suite.
 CONSTRAINTS: Unique.
 EXAMPLES: "Galaxy AI", "Moto AI", "Apple Intelligence".';

COMMENT ON COLUMN mobile_specs.lookup_ai_systems.brand_id IS 
'DEFINITION: Foreign Key to the brand owning this AI suite.
 AI LOGIC: 
 - Almost always NOT NULL (AI is a major differentiator).
 - Enforces exclusivity: "Apple Intelligence" can only be linked to "Apple" phones.';

COMMENT ON COLUMN mobile_specs.lookup_ai_systems.description IS 
'DEFINITION: High-level summary of the ecosystem (e.g., "Hybrid cloud and on-device generative AI suite").';

CREATE INDEX idx_ai_systems_brand ON mobile_specs.lookup_ai_systems(brand_id);

INSERT INTO mobile_specs.lookup_ai_systems (system_name, brand_id, description) VALUES
('Galaxy AI', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung'), 'Samsung Galaxy AI suite'),
('Apple Intelligence', (SELECT brand_id FROM public.brands WHERE brand_name = 'Apple'), 'Apple Intelligence AI system'),
('Gemini', (SELECT brand_id FROM public.brands WHERE brand_name = 'Google'), 'Google Gemini AI'),
('Moto AI', (SELECT brand_id FROM public.brands WHERE brand_name = 'Motorola'), 'Motorola AI features'),
('Origin AI', (SELECT brand_id FROM public.brands WHERE brand_name = 'Vivo'), 'Vivo Origin AI'),
('Hyper AI', (SELECT brand_id FROM public.brands WHERE brand_name = 'Xiaomi'), 'Xiaomi Hyper AI'),
('MagicOS AI', (SELECT brand_id FROM public.brands WHERE brand_name = 'Honor'), 'Honor MagicOS AI'),
('Next AI', (SELECT brand_id FROM public.brands WHERE brand_name = 'Realme'), 'Realme Next AI features'),
('Essential', (SELECT brand_id FROM public.brands WHERE brand_name = 'Nothing'), 'Nothing’s Essential AI features')
ON CONFLICT (system_name) DO NOTHING;

-- AI Processing Types Lookup
CREATE TABLE mobile_specs.lookup_ai_processing_types (
    processing_type_id SERIAL PRIMARY KEY,
    processing_type VARCHAR(30) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger
CREATE TRIGGER set_lookup_ai_processing_types_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_ai_processing_types
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_ai_processing_types
COMMENT ON TABLE mobile_specs.lookup_ai_processing_types IS 
'ENTITY: Registry of execution environments for Artificial Intelligence tasks.
 EXAMPLES: "On-device", "Cloud-based", "Hybrid".
 GOVERNANCE: RESTRICTED.
 - CRITICAL CONTEXT: 
   - "On-device" = Privacy-focused, works offline, requires powerful NPU (e.g., Snapdragon 8 Gen 3).
   - "Cloud-based" = Requires internet, potential privacy concerns, works on weaker hardware.
   - "Hybrid" = Intelligently switches based on task complexity.
 - AI USAGE: 
   - Use this to answer: "Can I use Galaxy AI without internet?" or "Is my data sent to the cloud?".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_ai_processing_types.processing_type_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_ai_processing_types.processing_type IS 
'DEFINITION: The architectural classification.
 CONSTRAINTS: Unique.
 VALUES: "On-device", "Cloud-based", "Hybrid".
 AI LOGIC: 
 - "On-device": High value for privacy-conscious users.
 - "Cloud-based": Necessary for massive models (e.g., Complex Video Generation).';

COMMENT ON COLUMN mobile_specs.lookup_ai_processing_types.description IS 
'DEFINITION: Technical explanation of the trade-offs (Latency vs. Privacy vs. Power).';

INSERT INTO mobile_specs.lookup_ai_processing_types (processing_type, description) VALUES
('On-device', 'AI processing entirely on device (private, no internet needed)'),
('Cloud-based', 'AI processing in cloud (requires internet connection)'),
('Hybrid', 'Combination of on-device and cloud processing'),
('Edge Computing', 'Processing at edge nodes for low latency');

-- Master AI Features Lookup (Standardized Names)
CREATE TABLE mobile_specs.lookup_ai_features (
    ai_feature_id SERIAL PRIMARY KEY,
    feature_name VARCHAR(100) NOT NULL UNIQUE,
    category VARCHAR(50) NOT NULL,
    description TEXT,
    requires_internet BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT chk_ai_category CHECK (category IN (
        'AI Core Features',
        'AI Camera Features', 
        'AI Photo Features',
        'AI Display Features',
        'AI Battery Features',
        'AI Performance Features',
        'AI Audio Features',
        'AI System Features'
    ))
);

-- Trigger
CREATE TRIGGER set_lookup_ai_features_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_ai_features
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_ai_features
COMMENT ON TABLE mobile_specs.lookup_ai_features IS 
'ENTITY: Dictionary of specific, granular AI capabilities and tools.
 EXAMPLES: "Magic Eraser", "Live Translate", "Best Take".
 GOVERNANCE: RESTRICTED.
 - CRITICAL CONTEXT: 
   - This table defines WHAT the phone can do (The Tool), whereas "lookup_ai_systems" defines WHO provides it (The Brand).
   - Use the "requires_internet" flag to strictly filter results for privacy-conscious users.
 - AI USAGE: 
   - "Show me phones that can remove objects from photos offline." -> Filter by feature="Object Removal" AND requires_internet=FALSE.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_ai_features.ai_feature_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_ai_features.feature_name IS 
'DEFINITION: The functional name of the feature.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - Normalize marketing terms here if possible, or use the "description" to map brand terms (e.g., "Magic Editor" -> "Subject Repositioning").
 - Search this column for user intents like "Edit photos", "Summarize calls".';

COMMENT ON COLUMN mobile_specs.lookup_ai_features.category IS 
'DEFINITION: The domain of the feature (Camera, Battery, System, etc.).
 CONSTRAINTS: Checked against a fixed list of 8 domains.
 AI LOGIC: 
 - Use this to group features for broad comparisons (e.g., "Who has better AI Camera features: Pixel or Samsung?").';

COMMENT ON COLUMN mobile_specs.lookup_ai_features.requires_internet IS 
'DEFINITION: Boolean flag indicating if the feature needs cloud processing.
 VALUES: 
 - TRUE: Data leaves the device (Privacy risk, Data usage).
 - FALSE: Runs locally on NPU (Private, Fast).
 AI LOGIC: 
 - If a user asks "Is this safe for sensitive work?", prioritize phones with more FALSE flags here.';

CREATE INDEX idx_ai_features_category ON mobile_specs.lookup_ai_features(category);

INSERT INTO mobile_specs.lookup_ai_features (feature_name, category, description, requires_internet) VALUES

-- ==================== AI CORE FEATURES ====================
('AI Assistant Integration', 'AI Core Features', 'Voice assistant with AI capabilities', TRUE),
('On-Device AI Model', 'AI Core Features', 'AI model running locally on device', FALSE),
('Visual Search', 'AI Core Features', 'Search using camera or screenshots', TRUE),
('Live Translation', 'AI Core Features', 'Real-time translation', TRUE),
('Voice Translation', 'AI Core Features', 'Real-time voice translation', TRUE),
('Conversational AI', 'AI Core Features', 'Natural conversation with AI', TRUE),
('Context-Aware AI', 'AI Core Features', 'AI understands app context', FALSE),
('Multi-Modal AI', 'AI Core Features', 'AI processes text, image, voice together', TRUE),

-- ==================== AI CAMERA FEATURES ====================
('AI Scene Detection', 'AI Camera Features', 'Automatic scene recognition', FALSE),
('AI Zoom Enhancement', 'AI Camera Features', 'AI-enhanced digital zoom', FALSE),
('AI Night Mode', 'AI Camera Features', 'AI-enhanced low-light photography', FALSE),
('AI Stabilization', 'AI Camera Features', 'AI-powered video stabilization', FALSE),
('Auto Zoom', 'AI Camera Features', 'Automatic subject tracking zoom', FALSE),
('Auto Center Stage', 'AI Camera Features', 'Auto-framing for video calls', FALSE),
('AI Camera Coach', 'AI Camera Features', 'AI coaching for better photos', FALSE),
('AI Best Take', 'AI Camera Features', 'AI selects best shot from burst', FALSE),

-- ==================== AI PHOTO FEATURES ====================
('AI Photo Enhancement', 'AI Photo Features', 'Automatic photo quality improvement', FALSE),
('Object Removal', 'AI Photo Features', 'Remove unwanted objects from photos', FALSE),
('Background Removal', 'AI Photo Features', 'Remove/change photo background', FALSE),
('Image Generation', 'AI Photo Features', 'Generate images from text/sketch', TRUE),
('Photo Search', 'AI Photo Features', 'AI-powered photo search in gallery', FALSE),
('Portrait Enhancement', 'AI Photo Features', 'AI portrait editing', FALSE),
('Sky Replacement', 'AI Photo Features', 'AI sky editing', FALSE),
('Photo Unblur', 'AI Photo Features', 'Deblur photos using AI', FALSE),
('Shadow Removal', 'AI Photo Features', 'Remove shadows from photos', FALSE),
('Photo Remaster', 'AI Photo Features', 'Enhance old/low-quality photos', FALSE),
('Subject Repositioning', 'AI Photo Features', 'Move subjects in photos', FALSE),
('AI Memory Creation', 'AI Photo Features', 'Auto-create memory movies', FALSE),
('Live Cutout', 'AI Photo Features', 'Extract subjects from photos', FALSE),
('Add Me Feature', 'AI Photo Features', 'Add photographer to group photo', FALSE),
('Emoji Generation', 'AI Photo Features', 'Generate custom emojis/stickers', TRUE),

-- ==================== AI DISPLAY FEATURES ====================
('AI Brightness Optimization', 'AI Display Features', 'Smart brightness adjustment', FALSE),
('AI Color Adaptation', 'AI Display Features', 'Smart color temperature adjustment', FALSE),
('AI Eye Protection', 'AI Display Features', 'AI-based eye strain reduction', FALSE),
('Screen Content Recognition', 'AI Display Features', 'Understand on-screen content', FALSE),
('Visual Intelligence', 'AI Display Features', 'AI understands what you see', FALSE),

-- ==================== AI BATTERY FEATURES ====================
('Smart Charging', 'AI Battery Features', 'AI-optimized charging patterns', FALSE),
('Adaptive Battery', 'AI Battery Features', 'AI learns usage patterns for battery', FALSE),
('App Power Management', 'AI Battery Features', 'AI manages app power consumption', FALSE),

-- ==================== AI PERFORMANCE FEATURES ====================
('Adaptive Performance', 'AI Performance Features', 'AI optimizes performance', FALSE),
('Thermal Management AI', 'AI Performance Features', 'AI-based thermal optimization', FALSE),
('Resource Management AI', 'AI Performance Features', 'AI manages system resources', FALSE),

-- ==================== AI AUDIO FEATURES ====================
('AI Noise Cancellation', 'AI Audio Features', 'AI removes background noise', FALSE),
('Audio Eraser', 'AI Audio Features', 'Remove unwanted sounds from videos', FALSE),
('Spatial Audio AI', 'AI Audio Features', 'AI-enhanced spatial audio', FALSE),
('AI Music Creation', 'AI Audio Features', 'Generate music using AI', TRUE),
('AI Playlist Generation', 'AI Audio Features', 'Auto-generate playlists', FALSE),

-- ==================== AI SYSTEM FEATURES ====================
('AI Writing Assistant', 'AI System Features', 'AI-powered writing help', TRUE),
('Email Summarization', 'AI System Features', 'AI summarizes emails', TRUE),
('Call Summarization', 'AI System Features', 'AI summarizes phone calls', FALSE),
('Note Taking AI', 'AI System Features', 'AI-enhanced note taking', TRUE),
('Transcript Generation', 'AI System Features', 'Auto transcribe audio/video', FALSE),
('Smart Reply', 'AI System Features', 'AI-generated reply suggestions', TRUE),
('App Prediction', 'AI System Features', 'Predict next app to use', FALSE),
('Smart Search', 'AI System Features', 'AI-powered universal search', FALSE),
('Notification Summary', 'AI System Features', 'Summarize notifications', FALSE),
('Priority Notifications', 'AI System Features', 'AI prioritizes important notifications', FALSE),
('Song Recognition', 'AI System Features', 'Identify songs playing', TRUE),
('Product Knowledge', 'AI System Features', 'AI product information assistant', TRUE),
('Screen Sharing Intelligence', 'AI System Features', 'AI understands shared screens', FALSE),
('Smart Album Organization', 'AI System Features', 'Auto-organize photos by AI', FALSE),
('AI Journal', 'AI System Features', 'AI-powered journaling', TRUE),
('Cross-App Actions', 'AI System Features', 'AI performs actions across apps', FALSE)
ON CONFLICT (feature_name) DO NOTHING;

-- Brand-Specific AI Feature Aliases
CREATE TABLE mobile_specs.lookup_ai_feature_aliases (
    alias_id SERIAL PRIMARY KEY,
    ai_feature_id INTEGER NOT NULL,
    brand_alias VARCHAR(100) NOT NULL,
    brand_id INTEGER,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT fk_ai_alias_feature 
        FOREIGN KEY (ai_feature_id) 
        REFERENCES mobile_specs.lookup_ai_features(ai_feature_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_ai_alias_brand 
        FOREIGN KEY (brand_id) 
        REFERENCES public.brands(brand_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT unique_ai_brand_alias UNIQUE (brand_alias, brand_id)
);

-- Trigger 
CREATE TRIGGER set_lookup_ai_feature_aliases_timestamp 
    BEFORE UPDATE ON mobile_specs.lookup_ai_feature_aliases
    FOR EACH ROW 
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_ai_feature_aliases
COMMENT ON TABLE mobile_specs.lookup_ai_feature_aliases IS 
'ENTITY: Dictionary mapping specific Brand Marketing Terms to Generic Technical Features.
 EXAMPLES: "Magic Eraser" -> "Object Removal", "Circle to Search" -> "Visual Search".
 GOVERNANCE: SAFE.
 - CRITICAL UTILITY: 
   - Allows the UI to display the "Correct Brand Name" (e.g., showing "Note Assist" for Samsung users, but "Take Notes" for Motorola users) while querying the SAME underlying data column.
   - Prevents database fragmentation (avoiding 50 columns for "Erase Object").
 - AI USAGE: 
   - If a user asks "Does iPhone have Magic Eraser?", the AI resolves "Magic Eraser" -> "Object Removal", then checks if Apple supports "Object Removal" (labeled "Clean Up").';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_ai_feature_aliases.alias_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_ai_feature_aliases.ai_feature_id IS 
'DEFINITION: Foreign Key to the canonical, technical feature definition.
 AI LOGIC: The "Source of Truth". All logic/comparisons happen on this ID.';

COMMENT ON COLUMN mobile_specs.lookup_ai_feature_aliases.brand_alias IS 
'DEFINITION: The exact marketing string used by the manufacturer.
 CONSTRAINTS: Unique per brand.
 EXAMPLE: "Nightography" (Samsung) vs "Night Sight" (Google).';

COMMENT ON COLUMN mobile_specs.lookup_ai_feature_aliases.brand_id IS 
'DEFINITION: Foreign Key to the brand.
 AI LOGIC: Scopes the alias. "Circle to Search" is valid for BOTH Samsung and Google, so two rows will exist.';

CREATE INDEX idx_ai_aliases_feature ON mobile_specs.lookup_ai_feature_aliases(ai_feature_id);
CREATE INDEX idx_ai_aliases_brand ON mobile_specs.lookup_ai_feature_aliases(brand_id);

-- Sample aliases (add more as needed)
INSERT INTO mobile_specs.lookup_ai_feature_aliases (ai_feature_id, brand_alias, brand_id) VALUES
-- Visual Search aliases
((SELECT ai_feature_id FROM mobile_specs.lookup_ai_features WHERE feature_name = 'Visual Search'),
 'Circle to Search', (SELECT brand_id FROM public.brands WHERE brand_name = 'Google')),
((SELECT ai_feature_id FROM mobile_specs.lookup_ai_features WHERE feature_name = 'Visual Search'),
 'Circle to Search', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),
 
-- Object Removal aliases
((SELECT ai_feature_id FROM mobile_specs.lookup_ai_features WHERE feature_name = 'Object Removal'),
 'Magic Eraser', (SELECT brand_id FROM public.brands WHERE brand_name = 'Google')),
((SELECT ai_feature_id FROM mobile_specs.lookup_ai_features WHERE feature_name = 'Object Removal'),
 'AI Object Eraser', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),
((SELECT ai_feature_id FROM mobile_specs.lookup_ai_features WHERE feature_name = 'Object Removal'),
 'AI Clean up', (SELECT brand_id FROM public.brands WHERE brand_name = 'Apple')),

-- AI Night Mode aliases
((SELECT ai_feature_id FROM mobile_specs.lookup_ai_features WHERE feature_name = 'AI Night Mode'),
 'AI Nightography', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),
((SELECT ai_feature_id FROM mobile_specs.lookup_ai_features WHERE feature_name = 'AI Night Mode'),
 'Auto Night Vision', (SELECT brand_id FROM public.brands WHERE brand_name = 'Motorola')),
((SELECT ai_feature_id FROM mobile_specs.lookup_ai_features WHERE feature_name = 'AI Night Mode'),
 'AI Night Vision', (SELECT brand_id FROM public.brands WHERE brand_name = 'Google')),

-- Note Taking aliases
((SELECT ai_feature_id FROM mobile_specs.lookup_ai_features WHERE feature_name = 'Note Taking AI'),
 'Note Assist', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),
((SELECT ai_feature_id FROM mobile_specs.lookup_ai_features WHERE feature_name = 'Note Taking AI'),
 'Take Notes', (SELECT brand_id FROM public.brands WHERE brand_name = 'Motorola'))

-- Add more aliases as you discover brand-specific names...
;

-- Step 19.2: MAIN AI CAPABILITIES TABLE

CREATE TABLE mobile_specs.ai_capabilities (
    ai_capability_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL UNIQUE,
    
    -- AI System Info
    ai_system_id INTEGER,  -- Proprietary AI name
    processing_type_id INTEGER,  -- On-device, Cloud, Hybrid
    
    -- Metadata
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_ai_cap_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_ai_cap_system 
        FOREIGN KEY (ai_system_id) 
        REFERENCES mobile_specs.lookup_ai_systems(ai_system_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_ai_cap_processing 
        FOREIGN KEY (processing_type_id) 
        REFERENCES mobile_specs.lookup_ai_processing_types(processing_type_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_ai_capabilities_timestamp
    BEFORE UPDATE ON mobile_specs.ai_capabilities
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.ai_capabilities
COMMENT ON TABLE mobile_specs.ai_capabilities IS 
'ENTITY: The central definition of a phone''s high-level AI identity.
 RELATIONSHIP: One-to-One (One Phone has exactly one AI Profile).
 GOVERNANCE: CRITICAL (Market Trend).
 - CORE METRIC: "AI Readiness".
 - AI LOGIC: 
   - Answers the high-level questions: "Does this phone have Galaxy AI?" or "Is this phone AI-capable?".
   - Separates the *Ecosystem* (System ID) from the *Privacy Model* (Processing Type).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.ai_capabilities.ai_capability_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.ai_capabilities.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.
 CONSTRAINTS: Unique.
 AI LOGIC: A phone can only belong to one primary AI ecosystem (e.g., a Pixel cannot have "Galaxy AI").';

COMMENT ON COLUMN mobile_specs.ai_capabilities.ai_system_id IS 
'DEFINITION: The Branding Suite (e.g., Galaxy AI, Apple Intelligence).
 AI LOGIC: 
 - Use this for grouping: "Show me all Galaxy AI phones".
 - If NULL, the phone is considered "Legacy/Non-AI".';

COMMENT ON COLUMN mobile_specs.ai_capabilities.processing_type_id IS 
'DEFINITION: The dominant architectural approach (On-device vs. Cloud vs. Hybrid).
 AI LOGIC: 
 - "On-device": High NPU requirement. Good for privacy.
 - "Cloud": Lower hardware requirement. Bad for privacy/data usage.
 - "Hybrid": The modern standard for flagships.';

-- Indexes
CREATE INDEX idx_ai_cap_model ON mobile_specs.ai_capabilities(model_id);
CREATE INDEX idx_ai_cap_system ON mobile_specs.ai_capabilities(ai_system_id);
CREATE INDEX idx_ai_cap_processing ON mobile_specs.ai_capabilities(processing_type_id);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('ai_capabilities', 'lookup_ai_systems', 'lookup_ai_processing_types',
                     'lookup_ai_features', 'lookup_ai_feature_aliases', 'phone_ai_features')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;

-- Step 19.3: JUNCTION TABLE

CREATE TABLE mobile_specs.phone_ai_features (
    model_id INTEGER NOT NULL,
    ai_feature_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, ai_feature_id),
    
    CONSTRAINT fk_phone_ai_feat_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_ai_feat_feature 
        FOREIGN KEY (ai_feature_id) 
        REFERENCES mobile_specs.lookup_ai_features(ai_feature_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_ai_features_timestamp
    BEFORE UPDATE ON mobile_specs.phone_ai_features 
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_ai_features
COMMENT ON TABLE mobile_specs.phone_ai_features IS 
'ENTITY: Junction table listing the specific AI tools enabled on a phone.
 RELATIONSHIP: Many-to-Many.
 EXAMPLES: "Pixel 8 Pro" <-> "Video Boost" AND "Magic Editor".
 GOVERNANCE: SAFE.
 - DATA TRUTH: 
   - Stores the CANONICAL feature ID (e.g., "Object Removal"). 
   - The UI layer is responsible for fetching the brand-specific alias (e.g., "Magic Eraser") from "lookup_ai_feature_aliases" if it exists.
 - AI USAGE: 
   - Source of truth for specific capability queries: "Which phones can summarize emails?".
   - Used to generate "Feature Comparison Matrices" (e.g., Pixel vs. Galaxy AI features).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_ai_features.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_ai_features.ai_feature_id IS 
'DEFINITION: Foreign Key to the technical feature definition.
 AI LOGIC: 
 - This ID maps to the *function*, not the marketing name.
 - Example: A Samsung phone and a Pixel phone might both link to the same "Object Removal" ID here, but the alias table will label them "Object Eraser" and "Magic Eraser" respectively.';

CREATE INDEX idx_phone_ai_feat_model ON mobile_specs.phone_ai_features(model_id);
CREATE INDEX idx_phone_ai_feat_feature ON mobile_specs.phone_ai_features(ai_feature_id);


-- Step 20: Extra features table
-- Step 20.1: Master Extra Features Lookup

CREATE TABLE mobile_specs.lookup_extra_features (
    extra_feature_id SERIAL PRIMARY KEY,
    feature_name VARCHAR(100) NOT NULL UNIQUE,
    category VARCHAR(50) NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT chk_extra_category CHECK (category IN (
        'Ecosystem & Connectivity',
        'Gestures & Controls',
        'Display & Screen',
        'Services & Subscriptions',
        'Charging Features',
        'Hardware Features',
        'Productivity',
        'UI Customization',
        'Ecosystem Integration',
        'Other Features'
    ))
);

-- Trigger
CREATE TRIGGER set_lookup_extra_features_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_extra_features
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_extra_features
COMMENT ON TABLE mobile_specs.lookup_extra_features IS 
'ENTITY: Registry of "Quality of Life" features, gestures, and ecosystem perks.
 EXAMPLES: "Desktop Mode" (DeX), "Bypass Charging", "Quick Torch" (Moto Chop).
 GOVERNANCE: FLEXIBLE.
 - CRITICAL CONTEXT: 
   - This table captures the "Nice-to-Haves" that often decide a purchase.
   - It acts as a "Catch-All" for features that do not fit into strict hardware tables (like Camera or Battery).
 - AI USAGE: 
   - "Best phone for gamers": Search for "Bypass Charging" (Protects battery heat).
   - "Productivity powerhouse": Search for "Desktop Mode" (Samsung DeX/Motorola Ready For).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_extra_features.extra_feature_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_extra_features.feature_name IS 
'DEFINITION: The standardized feature name.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - Normalize brand-specific terms here. 
 - Example: "Moto Chop" -> "Quick Torch". "Ready For" -> "Desktop Mode".';

COMMENT ON COLUMN mobile_specs.lookup_extra_features.category IS 
'DEFINITION: Grouping mechanism for UI sorting.
 VALUES: "Gestures & Controls", "Connectivity", "Charging Features", etc.
 AI LOGIC: 
 - Use "Charging Features" here for SOFTWARE features (like Bypass Charging), distinct from HARDWARE specs (like 120W speed).';

COMMENT ON COLUMN mobile_specs.lookup_extra_features.description IS 
'DEFINITION: Explanation of the feature''s benefit (e.g., "Direct power bypass to motherboard to reduce heat").';

CREATE INDEX idx_extra_features_category ON mobile_specs.lookup_extra_features(category);

INSERT INTO mobile_specs.lookup_extra_features (feature_name, category, description) VALUES

-- ==================== CONNECTIVITY ====================
('Desktop Mode', 'Ecosystem & Connectivity', 'Desktop experience when connected to monitor'),
('Wireless Desktop Mode', 'Ecosystem & Connectivity', 'Wireless desktop connectivity'),
('Wireless File Sharing', 'Ecosystem & Connectivity', 'Share files wirelessly between devices'),
('Name Sharing', 'Ecosystem & Connectivity', 'Share contact info by bringing devices together'),
('Wireless Networking Chip', 'Ecosystem & Connectivity', 'Custom wireless networking hardware'),
('Device Connectivity Hub', 'Ecosystem & Connectivity', 'Connect and control multiple devices'),
('Screen Casting', 'Ecosystem & Connectivity', 'Cast screen to external displays'),
('Ecosystem Compatibility', 'Ecosystem & Connectivity', 'Integration with brand ecosystem devices'),

-- ==================== GESTURES & CONTROLS ====================
('Quick Torch', 'Gestures & Controls', 'Fast flashlight activation gesture'),
('Quick Camera Launch', 'Gestures & Controls', 'Quick camera access gesture'),
('Quick App Launch', 'Gestures & Controls', 'Quick launch apps with gestures'),
('Lift to Wake', 'Gestures & Controls', 'Screen wakes when phone is lifted'),
('Pickup to Silence', 'Gestures & Controls', 'Silence calls by picking up phone'),
('Flip for DND', 'Gestures & Controls', 'Activate Do Not Disturb by flipping phone'),
('Three Finger Screenshot', 'Gestures & Controls', 'Take screenshot with three fingers'),
('Swipe to Split', 'Gestures & Controls', 'Split screen with swipe gesture'),
('Tap to Wake', 'Gestures & Controls', 'Wake screen by tapping'),
('Quick Tap Gesture', 'Gestures & Controls', 'Quick actions with back tap'),
('Jump to Camera', 'Gestures & Controls', 'Quick camera access from lock screen'),
('Customizable Action Button', 'Gestures & Controls', 'Programmable physical button for shortcuts'),
('Sidebar Access', 'Gestures & Controls', 'Quick access sidebar'),
('Video Recording Gestures', 'Gestures & Controls', 'Gesture controls during video recording'),
('Off-Screen Media Control', 'Gestures & Controls', 'Control media when screen is off'),

-- ==================== DISPLAY & SCREEN ====================
('Screen Recorder', 'Display & Screen', 'Built-in screen recording'),
('Reading Mode', 'Display & Screen', 'Optimized reading experience'),
('One-Handed Mode', 'Display & Screen', 'Compact UI for one-handed use'),
('Live Captions', 'Display & Screen', 'Real-time captions for media'),
('Always-On Now Bar', 'Display & Screen', 'Persistent information bar on screen'),

-- ==================== SERVICES & SUBSCRIPTIONS ====================
('Extended Warranty Service', 'Services & Subscriptions', 'Premium care and support service'),
('Health Tracking Service', 'Services & Subscriptions', 'Health and fitness tracking platform'),
('Digital Wallet Service', 'Services & Subscriptions', 'Payments and digital wallet'),
('AI Service Subscription', 'Services & Subscriptions', 'AI features subscription'),

-- ==================== CHARGING FEATURES ====================
('Bypass Charging', 'Charging Features', 'Direct power bypass during gaming/intensive use'),

-- ==================== HARDWARE FEATURES ====================
('Hardware Ray Tracing', 'Hardware Features', 'Hardware-accelerated ray tracing graphics'),
('Custom Wireless Chip', 'Hardware Features', 'Proprietary wireless networking chip'),

-- ==================== PRODUCTIVITY ====================
('Modes and Routines', 'Productivity', 'Automated modes and routine setup'),
('Unplugged Mode', 'Productivity', 'Digital wellbeing focused mode'),
('Audio Mixing Tools', 'Productivity', 'Built-in audio editing and mixing'),

-- ==================== UI CUSTOMIZATION ====================
('Advanced UI Customization', 'UI Customization', 'Deep system UI customization tools'),
('Multi-UI Control', 'UI Customization', 'Control multiple UI variations'),

-- ==================== ECOSYSTEM INTEGRATION ====================
('Ecosystem Device Integration', 'Ecosystem Integration', 'Seamless integration with brand ecosystem')
ON CONFLICT (feature_name) DO NOTHING;

-- Step 20.2: Brand-Specific Extra Feature Aliases

CREATE TABLE mobile_specs.lookup_extra_feature_aliases (
    alias_id SERIAL PRIMARY KEY,
    extra_feature_id INTEGER NOT NULL,
    brand_alias VARCHAR(100) NOT NULL,
    brand_id INTEGER,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT fk_extra_alias_feature 
        FOREIGN KEY (extra_feature_id) 
        REFERENCES mobile_specs.lookup_extra_features(extra_feature_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_extra_alias_brand 
        FOREIGN KEY (brand_id) 
        REFERENCES public.brands(brand_id)
        ON DELETE SET NULL
        ON UPDATE CASCADE,
    
    CONSTRAINT unique_extra_brand_alias UNIQUE (brand_alias, brand_id)
);

-- Trigger
CREATE TRIGGER set_lookup_extra_feature_aliases_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_extra_feature_aliases
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_extra_feature_aliases
COMMENT ON TABLE mobile_specs.lookup_extra_feature_aliases IS 
'ENTITY: Dictionary mapping specific Brand Marketing Terms to Generic "Extra" Features.
 EXAMPLES: "AirDrop" -> "Wireless File Sharing", "Samsung DeX" -> "Desktop Mode".
 GOVERNANCE: SAFE.
 - CRITICAL UTILITY: 
   - Handles the "Tower of Babel" problem where every brand invents a new name for the same technology.
   - Allows the AI to recognize "Quick Share", "AirDrop", and "Nearby Share" as the same functional category ("Wireless File Sharing") while preserving the brand flavor.
 - AI USAGE: 
   - "Show me phones with DeX": The AI resolves "DeX" -> "Desktop Mode" (Samsung only).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_extra_feature_aliases.alias_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_extra_feature_aliases.extra_feature_id IS 
'DEFINITION: Foreign Key to the canonical feature definition.
 AI LOGIC: The "Source of Truth" for functional comparisons.';

COMMENT ON COLUMN mobile_specs.lookup_extra_feature_aliases.brand_alias IS 
'DEFINITION: The exact marketing string used by the manufacturer.
 CONSTRAINTS: Unique per brand.
 EXAMPLE: "Moto Unplugged" (Motorola) vs "Focus Mode" (Generic).';

COMMENT ON COLUMN mobile_specs.lookup_extra_feature_aliases.brand_id IS 
'DEFINITION: Foreign Key to the brand.
 AI LOGIC: Essential for filtering. "Quick Share" is now cross-brand (Google/Samsung), while "AirDrop" is strictly Apple.';

CREATE INDEX idx_extra_aliases_feature ON mobile_specs.lookup_extra_feature_aliases(extra_feature_id);
CREATE INDEX idx_extra_aliases_brand ON mobile_specs.lookup_extra_feature_aliases(brand_id);

-- Insert brand aliases
INSERT INTO mobile_specs.lookup_extra_feature_aliases (extra_feature_id, brand_alias, brand_id) VALUES

-- Desktop Mode
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Desktop Mode'),
 'Samsung DeX', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),

((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Wireless Desktop Mode'),
 'Samsung Wireless DeX', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),

-- File Sharing
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Wireless File Sharing'),
 'Quick Share', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Wireless File Sharing'),
 'Quick Share', (SELECT brand_id FROM public.brands WHERE brand_name = 'Google')),
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Wireless File Sharing'),
 'Quick Share', (SELECT brand_id FROM public.brands WHERE brand_name = 'Motorola')),
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Wireless File Sharing'),
 'AirDrop', (SELECT brand_id FROM public.brands WHERE brand_name = 'Apple')),

-- Name Sharing
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Name Sharing'),
 'Name Drop', (SELECT brand_id FROM public.brands WHERE brand_name = 'Apple')),

-- Screen Casting
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Screen Casting'),
 'Google Cast', (SELECT brand_id FROM public.brands WHERE brand_name = 'Google')),
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Screen Casting'),
 'Screen Cast', (SELECT brand_id FROM public.brands WHERE brand_name = 'Motorola')),

-- Device Connectivity
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Device Connectivity Hub'),
 'Moto Smart Connect', (SELECT brand_id FROM public.brands WHERE brand_name = 'Motorola')),

-- Hardware
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Custom Wireless Chip'),
 'Apple-designed wireless networking chip (N1)', (SELECT brand_id FROM public.brands WHERE brand_name = 'Apple')),

-- Action Button
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Customizable Action Button'),
 'Action Button', (SELECT brand_id FROM public.brands WHERE brand_name = 'Apple')),

-- Services
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Extended Warranty Service'),
 'Samsung Care+', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Health Tracking Service'),
 'Samsung Health', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Digital Wallet Service'),
 'Samsung Wallet', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'AI Service Subscription'),
 'Google AI subscription for free for 1 Year', (SELECT brand_id FROM public.brands WHERE brand_name = 'Google')),

-- Productivity
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Modes and Routines'),
 'Mode and Routine Setup', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Unplugged Mode'),
 'Moto Unplugged', (SELECT brand_id FROM public.brands WHERE brand_name = 'Motorola')),
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Audio Mixing Tools'),
 'Audio Mix', (SELECT brand_id FROM public.brands WHERE brand_name = 'Apple')),

-- UI Customization
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Advanced UI Customization'),
 'Samsung GoodLock', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Multi-UI Control'),
 'Design control by Funtouch OS and OriginOS', (SELECT brand_id FROM public.brands WHERE brand_name = 'Vivo')),

-- Ecosystem
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Ecosystem Device Integration'),
 'Samsung Galaxy Ecosystem Compatibility', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung')),

-- Now Bar
((SELECT extra_feature_id FROM mobile_specs.lookup_extra_features WHERE feature_name = 'Always-On Now Bar'),
 'Now Bar', (SELECT brand_id FROM public.brands WHERE brand_name = 'Samsung'))
ON CONFLICT (brand_alias, brand_id) DO NOTHING;

-- Step 20.3 Junction Table

CREATE TABLE mobile_specs.phone_extra_features (
    model_id INTEGER NOT NULL,
    extra_feature_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, extra_feature_id),
    
    CONSTRAINT fk_phone_extra_feat_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_phone_extra_feat_feature 
        FOREIGN KEY (extra_feature_id) 
        REFERENCES mobile_specs.lookup_extra_features(extra_feature_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE
);

-- Trigger
CREATE TRIGGER set_phone_extra_features_timestamp
    BEFORE UPDATE ON mobile_specs.phone_extra_features 
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_extra_features
COMMENT ON TABLE mobile_specs.phone_extra_features IS 
'ENTITY: Junction table listing the specific "Quality of Life" features enabled on a phone.
 RELATIONSHIP: Many-to-Many.
 EXAMPLES: "Samsung S24 Ultra" <-> "Desktop Mode" (DeX) AND "Wireless PowerShare".
 GOVERNANCE: FLEXIBLE.
 - DATA TRUTH: 
   - Stores the CANONICAL feature ID.
   - The UI/AI must intelligently map this to the brand-specific alias (from "lookup_extra_feature_aliases") when displaying to the user.
 - AI USAGE: 
   - "Does the Pixel 8 have DeX?" -> AI checks for "Desktop Mode" on Pixel 8 -> Result: FALSE.
   - "Does S24 have AirDrop?" -> AI checks for "Wireless File Sharing" on S24 -> Result: TRUE (It has Quick Share, which is the functional equivalent).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_extra_features.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_extra_features.extra_feature_id IS 
'DEFINITION: Foreign Key to the canonical feature definition.
 AI LOGIC: 
 - Use this ID for all cross-brand comparisons.
 - Do NOT filter by the "brand_alias" string directly, as that is for display only.';

CREATE INDEX idx_phone_extra_feat_model ON mobile_specs.phone_extra_features(model_id);
CREATE INDEX idx_phone_extra_feat_feature ON mobile_specs.phone_extra_features(extra_feature_id);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('lookup_extra_features', 'lookup_extra_feature_aliases', 'phone_extra_features')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;


-- Step 21: In the box table
-- Step 21.1: IN THE BOX 

-- Lookup Table for Box Items
CREATE TABLE mobile_specs.lookup_box_items (
    box_item_id SERIAL PRIMARY KEY,
    item_name VARCHAR(50) NOT NULL UNIQUE,
    category VARCHAR(30) NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT chk_box_category CHECK (category IN (
        'Essential',
        'Charging Accessories',
        'Protective Accessories',
        'Documentation',
        'Premium Extras',
        'Other'
    ))
);

-- Trigger
CREATE TRIGGER set_lookup_box_items_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_box_items
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_box_items
COMMENT ON TABLE mobile_specs.lookup_box_items IS 
'ENTITY: Registry of physical items included in the retail packaging.
 EXAMPLES: "Wall Charger", "Phone Case", "SIM Ejector Tool".
 GOVERNANCE: RESTRICTED.
 - CRITICAL CONTEXT: 
   - Defines the "Unboxing Value". 
   - Crucial for answering: "Do I need to buy a separate charger?".
   - Allows the AI to flag "Hidden Costs" (e.g., Phone A is cheaper but requires a ₹2,000 charger purchase).
 - AI USAGE: 
   - "Show me phones that still include a charger." -> Filter phones linked to "Wall Charger".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_box_items.box_item_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_box_items.item_name IS 
'DEFINITION: The standardized name of the accessory.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Handset with Pre-applied Screen Protector": High value item for budget buyers (saves ₹500+ and effort).
 - "Wall Charger": The single most requested filter in 2024/2025.';

COMMENT ON COLUMN mobile_specs.lookup_box_items.category IS 
'DEFINITION: Grouping for UI display.
 VALUES: "Essential", "Charging Accessories", "Protective Accessories", etc.
 AI LOGIC: 
 - Use to summarize the unboxing experience (e.g., "Minimalist Packaging" vs. "Fully Loaded").';

CREATE INDEX idx_box_items_category ON mobile_specs.lookup_box_items(category);

INSERT INTO mobile_specs.lookup_box_items (item_name, category, description) VALUES
-- Essential Items
('Handset', 'Essential', 'The phone device itself'),
('Handset with Pre-applied Screen Protector', 'Essential', 'Phone with screen protector already applied'),
('SIM Ejector Tool', 'Essential', 'SIM card ejector pin'),

-- Charging Accessories
('Wall Charger', 'Charging Accessories', 'AC wall charger adapter'),
('USB-C to C Cable', 'Charging Accessories', 'USB charging and data cable both ends Type-C'),
('USB-A to C Cable', 'Charging Accessories', 'USB charging and data cable one ends Type-A other end Type-C'),

-- Protective Accessories
('Screen Protector', 'Protective Accessories', 'Separate screen protector film'),
('Phone Case', 'Protective Accessories', 'Protective phone case'),

-- Documentation
('User Manual', 'Documentation', 'Physical user manual'),
('Quick Start Guide', 'Documentation', 'Quick setup guide'),
('Warranty Card', 'Documentation', 'Warranty information card'),
('Safety Information', 'Documentation', 'Safety and legal information'),
('QR Code Documentation', 'Documentation', 'Digital documentation via QR code'),

-- Premium Extras
('Signature Packaging Fragrance', 'Premium Extras', 'Premium unboxing experience scent'),

-- Other
('Stylus Pen', 'Other', 'Digital stylus/pen (S Pen, Apple Pencil, etc.)'),
('Stickers', 'Other', 'Brand stickers'),
('Cleaning Cloth', 'Other', 'Microfiber cleaning cloth'),
('Cable Adapter', 'Other', 'USB adapter or converter')
ON CONFLICT (item_name) DO NOTHING;

-- Step 21.2: Junction Table: Phone to Box Contents
CREATE TABLE mobile_specs.phone_box_contents (
    model_id INTEGER NOT NULL,
    box_item_id INTEGER NOT NULL,
    item_specification VARCHAR(150),  -- Details: "120W", "Type C-C", "Transparent", etc.
    quantity SMALLINT DEFAULT 1,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    PRIMARY KEY (model_id, box_item_id),
    
    CONSTRAINT fk_box_contents_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_box_contents_item 
        FOREIGN KEY (box_item_id) 
        REFERENCES mobile_specs.lookup_box_items(box_item_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT chk_quantity CHECK (quantity > 0 AND quantity <= 10)
);

-- Trigger
CREATE TRIGGER set_phone_box_contents_timestamp
    BEFORE UPDATE ON mobile_specs.phone_box_contents
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.phone_box_contents
COMMENT ON TABLE mobile_specs.phone_box_contents IS 
'ENTITY: Junction table listing the exact physical contents of the retail box for a specific phone.
 RELATIONSHIP: Many-to-Many.
 EXAMPLES: "Redmi Note 13 Pro+" <-> "Wall Charger" (Spec: "120W") AND "Case" (Spec: "Dark Grey TPU").
 GOVERNANCE: SAFE.
 - CRITICAL CONTEXT: 
   - This is the "Hidden Value" table.
   - Use "item_specification" to differentiate between a generic 10W brick and a high-value 120W GaN charger.
 - AI USAGE: 
   - "Does it come with a fast charger?" -> Check for "Wall Charger" item AND Parse "item_specification" for wattage (e.g., "67W").
   - "What''s in the box?" -> List all linked items with their specs.';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.phone_box_contents.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.phone_box_contents.box_item_id IS 
'DEFINITION: Foreign Key to the generic item category (e.g., "Wall Charger").';

COMMENT ON COLUMN mobile_specs.phone_box_contents.item_specification IS 
'DEFINITION: Specific details about the included item.
 EXAMPLES: "120W GaN", "Braided USB-C to C (1m)", "Transparent Silicone".
 AI LOGIC: 
 - This string contains the "Value". 
 - A "Wall Charger" with spec "10W" is worth ₹500. A "Wall Charger" with spec "120W" is worth ₹2,500.
 - Use this text to generate precise summaries.';

COMMENT ON COLUMN mobile_specs.phone_box_contents.quantity IS 
'DEFINITION: Count of items. Usually 1.
 EXAMPLES: 2 (Stickers), 1 (Case).';

CREATE INDEX idx_box_contents_item ON mobile_specs.phone_box_contents(box_item_id);

-- Verify
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_name IN ('lookup_box_items', 'phone_box_contents')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;


-- Step 22: Images table
-- Step 22.1: Lookup Table for Image Types

CREATE TABLE mobile_specs.lookup_image_types (
    image_type_id SERIAL PRIMARY KEY,
    image_type_name VARCHAR(50) NOT NULL UNIQUE,
    category VARCHAR(30) NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    CONSTRAINT chk_image_category CHECK (category IN (
        'Product Views',
        'Feature Highlights',
        'Marketing',
        'Technical'
    ))
);

-- Trigger 
CREATE TRIGGER set_lookup_image_types_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_image_types
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_image_types
COMMENT ON TABLE mobile_specs.lookup_image_types IS 
'ENTITY: Registry of standardized visual asset classifications.
 EXAMPLES: "Front View", "Hero Image", "Internal Components".
 GOVERNANCE: SAFE.
 - CRITICAL CONTEXT: 
   - This table structures the "Gallery" experience.
   - It prevents the "Random Image Problem" where a specs sheet shows a lifestyle photo instead of the product front.
 - AI USAGE: 
   - "Show me the charging port": AI filters for "Bottom View" or "Port Layout".
   - "What does it look like folded?": AI filters for "Folded View" (Crucial for Foldables).
   - "Show me the internals": AI filters for "Internal Components" (Teardowns).';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_image_types.image_type_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_image_types.image_type_name IS 
'DEFINITION: The functional role of the image.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Hero Image": The default thumbnail for search results/cards.
 - "Front View": The required image for "Compare Size" tools.
 - "Back View": Essential for "Camera bump" inspections.';

COMMENT ON COLUMN mobile_specs.lookup_image_types.category IS 
'DEFINITION: Grouping for UI organization.
 VALUES: "Product Views" (Gallery), "Technical" (Dimensions), "Marketing" (Banners).';

CREATE INDEX idx_image_types_category ON mobile_specs.lookup_image_types(category);

INSERT INTO mobile_specs.lookup_image_types (image_type_name, category, description) VALUES
-- Product Views (360° standard views)
('Front View', 'Product Views', 'Front-facing view of the phone'),
('Back View', 'Product Views', 'Rear view showing camera and design'),
('Top View', 'Product Views', 'Top edge view'),
('Bottom View', 'Product Views', 'Bottom edge view'),
('Left Side View', 'Product Views', 'Left side profile'),
('Right Side View', 'Product Views', 'Right side profile'),
('Angled View', 'Product Views', '45-degree angled product shot'),
('Folded View', 'Product Views', 'Foldable phone in folded state'),
('Unfolded View', 'Product Views', 'Foldable phone fully open'),

-- Feature Highlights
('Display Feature', 'Feature Highlights', 'Showcasing display capabilities'),
('Camera Feature', 'Feature Highlights', 'Highlighting camera system'),
('Charging Feature', 'Feature Highlights', 'Demonstrating charging capabilities'),
('Design Feature', 'Feature Highlights', 'Showcasing design elements'),
('Performance Feature', 'Feature Highlights', 'Performance demonstration'),
('AI Feature', 'Feature Highlights', 'AI capabilities showcase'),
('Gaming Feature', 'Feature Highlights', 'Gaming performance showcase'),
('Durability Feature', 'Feature Highlights', 'IP rating, drop test, durability'),

-- Marketing
('Hero Image', 'Marketing', 'Primary marketing hero shot'),
('Lifestyle Image', 'Marketing', 'Phone in lifestyle context'),
('Comparison Image', 'Marketing', 'Side-by-side comparison shots'),
('Promotional Banner', 'Marketing', 'Promotional/banner image'),

-- Technical
('Dimension Diagram', 'Technical', 'Technical dimensions and measurements'),
('Port Layout', 'Technical', 'Showing ports and button placement'),
('Internal Components', 'Technical', 'Teardown or internal components view')
ON CONFLICT (image_type_name) DO NOTHING;

-- Step 22.2: Main Images Table
CREATE TABLE mobile_specs.images (
    image_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL,
    cdn_url VARCHAR(500) NOT NULL,
    image_type_id INTEGER NOT NULL,
    color VARCHAR(100),  -- Must match a color from body_features.colors
    is_primary BOOLEAN DEFAULT FALSE,
    display_order SMALLINT,  -- For sorting images in galleries
    alt_text VARCHAR(200),  -- For accessibility
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_images_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_images_type 
        FOREIGN KEY (image_type_id) 
        REFERENCES mobile_specs.lookup_image_types(image_type_id)
        ON DELETE RESTRICT
        ON UPDATE CASCADE,
    
    -- Constraints
    CONSTRAINT chk_images_display_order CHECK (display_order >= 0 AND display_order <= 9999)
);

    -- Only one primary image per model-color combination
CREATE UNIQUE INDEX unique_primary_per_color 
ON mobile_specs.images (
    model_id,
    COALESCE(color, 'NO_COLOR')
)
WHERE is_primary = TRUE;

-- Trigger 
CREATE TRIGGER set_images_timestamp
    BEFORE UPDATE ON mobile_specs.images
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.images
COMMENT ON TABLE mobile_specs.images IS 
'ENTITY: Central repository for all visual assets associated with a specific phone model.
 RELATIONSHIP: One-to-Many (One Phone -> Many Images).
 EXAMPLES: "Pixel 8 Pro (Bay Blue) - Front View", "Pixel 8 Pro (Obsidian) - Back View".
 GOVERNANCE: SAFE.
 - CRITICAL CONTEXT: 
   - This table drives the entire "Gallery" and "Color Selection" UI.
   - It respects the "Color Variant" logic: if a user selects "Mint", the UI fetches images where color="Mint".
 - AI USAGE: 
   - "Show me the blue one": Filter by color LIKE "%Blue%".
   - "What does the camera look like?": Filter by image_type="Back View" or "Camera Feature".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.images.image_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.images.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.images.cdn_url IS 
'DEFINITION: Direct URL to the image file (usually hosted on S3/Cloudinary/CDN).
 FORMAT: WebP or Optimized JPEG preferred.';

COMMENT ON COLUMN mobile_specs.images.image_type_id IS 
'DEFINITION: Foreign Key to the image classification (e.g., Front View, Hero Shot).
 AI LOGIC: Controls *where* the image appears (e.g., Search Results vs. Detail Gallery).';

COMMENT ON COLUMN mobile_specs.images.color IS 
'DEFINITION: The specific color variant shown in the image.
 CONSTRAINT: Should loosely match the marketing names in "body_design" (e.g., "Phantom Black").
 AI LOGIC: 
 - If NULL, the image is considered "Generic" or "Color-Neutral" (e.g., a zoomed-in shot of the lens, or a UI screenshot).';

COMMENT ON COLUMN mobile_specs.images.is_primary IS 
'DEFINITION: Boolean flag indicating the "Default" image for this specific color.
 CONSTRAINT: Enforced by unique index (One Primary per Color).
 UI LOGIC: 
 - This is the image shown in the cart or search results when this color is selected.';

COMMENT ON COLUMN mobile_specs.images.display_order IS 
'DEFINITION: Sorting weight for gallery view.
 LOGIC: Lower numbers appear first (e.g., 1=Front, 2=Back, 3=Side).';

COMMENT ON COLUMN mobile_specs.images.alt_text IS 
'DEFINITION: Accessibility text description.
 USAGE: Essential for screen readers and SEO.';

-- Indexes
CREATE INDEX idx_images_model ON mobile_specs.images(model_id);
CREATE INDEX idx_images_type ON mobile_specs.images(image_type_id);
CREATE INDEX idx_images_color ON mobile_specs.images(color);
CREATE INDEX idx_images_primary ON mobile_specs.images(is_primary) WHERE is_primary = TRUE;
CREATE INDEX idx_images_display_order ON mobile_specs.images(model_id, display_order);

-- Verify
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_name IN ('images', 'lookup_image_types')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;


-- Step 23: Youtube Videos table
-- Step 23.1: Lookup Table for Video Types

CREATE TABLE mobile_specs.lookup_video_types (
    video_type_id SERIAL PRIMARY KEY,
    type_name VARCHAR(50) NOT NULL UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

-- Trigger 
CREATE TRIGGER set_lookup_video_types_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_video_types
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_video_types
COMMENT ON TABLE mobile_specs.lookup_video_types IS 
'ENTITY: Registry of standardized video content categories.
 EXAMPLES: "Review", "Camera Test", "Teardown".
 GOVERNANCE: SAFE.
 - CRITICAL CONTEXT: 
   - This table powers the "Reviews & Media" section of the product page.
   - It allows the AI to distinguish between "Hype" (Unboxing) and "Evidence" (Battery Test).
 - AI USAGE: 
   - "Is the battery good?": Filter for "Battery Test" videos.
   - "How durable is it?": Filter for "Durability Test" (e.g., JerryRigEverything).
   - "Pixel 8 vs Galaxy S24": Filter for "Comparison" or "Vs Video".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_video_types.video_type_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_video_types.type_name IS 
'DEFINITION: The functional category of the video.
 CONSTRAINTS: Unique.
 AI LOGIC: 
 - "Long-term Review": High value for older phones (checks aging).
 - "After Update": Critical for checking if bugs were fixed (e.g., "Green Line issue fixed?").
 - "Gaming Test": Essential for performance queries (FPS counters, Thermals).';

COMMENT ON COLUMN mobile_specs.lookup_video_types.description IS 
'DEFINITION: User-friendly explanation of what the category covers.';

INSERT INTO mobile_specs.lookup_video_types (type_name, description) VALUES
('Review', 'Comprehensive phone review'),
('Unboxing', 'Unboxing and first impressions'),
('Long-term Review', 'Review after extended usage (weeks/months)'),
('Comparison', 'Comparison with other phones'),
('Camera Test', 'Detailed camera performance testing'),
('Gaming Test', 'Gaming performance and thermal testing'),
('Battery Test', 'Battery life and charging speed tests'),
('Durability Test', 'Drop test, scratch test, bend test'),
('Tips & Tricks', 'Tips, tricks, and hidden features'),
('Tutorial', 'How-to guides and setup tutorials'),
('Hands-on', 'Initial hands-on experience'),
('Vs Video', 'Direct head-to-head comparison'),
('Feature Spotlight', 'Focus on specific features'),
('Teardown', 'Internal components teardown'),
('After Update', 'Review after major software update')
ON CONFLICT (type_name) DO NOTHING;

-- Step 23.2: Lookup Table for YouTube Channels (Creators)
CREATE TABLE mobile_specs.lookup_youtube_channels (
    channel_id SERIAL PRIMARY KEY,
    channel_name VARCHAR(100) NOT NULL,
    channel_url VARCHAR(255) NOT NULL UNIQUE,
    subscriber_count INTEGER,  -- Optional: for sorting by popularity
    verified BOOLEAN DEFAULT FALSE,
    country VARCHAR(50),
    language VARCHAR(30),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    
    CONSTRAINT chk_subscriber_count CHECK (subscriber_count >= 0)
);

CREATE INDEX idx_youtube_channels_name ON mobile_specs.lookup_youtube_channels (LOWER(channel_name));
CREATE INDEX idx_youtube_channels_country ON mobile_specs.lookup_youtube_channels(country);
CREATE INDEX idx_youtube_channels_subscribers ON mobile_specs.lookup_youtube_channels(subscriber_count DESC);

-- Trigger for auto-updating updated_at
CREATE TRIGGER set_youtube_channels_timestamp
    BEFORE UPDATE ON mobile_specs.lookup_youtube_channels
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.lookup_youtube_channels
COMMENT ON TABLE mobile_specs.lookup_youtube_channels IS 
'ENTITY: Registry of trusted tech reviewers and media outlets.
 EXAMPLES: "MKBHD" (Global/English), "Trakin Tech" (India/Hindi).
 GOVERNANCE: SAFE.
 - CRITICAL CONTEXT: 
   - This table allows the AI to curate "Trusted Voices".
   - It enables language-specific filtering (e.g., showing only Hindi reviews to a Hindi-speaking user).
 - AI USAGE: 
   - "Show me Hindi reviews": Filter by language="Hindi".
   - "What does JerryRigEverything say about durability?": Filter by channel_name="JerryRigEverything" AND video_type="Durability Test".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.lookup_youtube_channels.channel_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.lookup_youtube_channels.channel_name IS 
'DEFINITION: The public name of the creator/channel.
 AI LOGIC: Used for display and "Source Attribution" (e.g., "According to Mrwhosetheboss...").';

COMMENT ON COLUMN mobile_specs.lookup_youtube_channels.channel_url IS 
'DEFINITION: The canonical URL of the channel page.
 CONSTRAINTS: Unique.';

COMMENT ON COLUMN mobile_specs.lookup_youtube_channels.verified IS 
'DEFINITION: Boolean flag indicating if the channel is a "Trusted Source".
 AI LOGIC: 
 - TRUE: High authority. The AI should prioritize summaries from these channels.
 - FALSE: User submissions or smaller channels (use with caution).';

COMMENT ON COLUMN mobile_specs.lookup_youtube_channels.country IS 
'DEFINITION: The primary region of the creator.
 AI LOGIC: 
 - "India": Prioritize these for pricing/availability queries (as Indian units often differ from Global units).
 - "USA/UK": Good for general tech deep dives, but may reference irrelevant pricing ($ vs ₹).';

COMMENT ON COLUMN mobile_specs.lookup_youtube_channels.language IS 
'DEFINITION: The primary language of the content.
 VALUES: "English", "Hindi", "Tamil", etc.
 AI LOGIC: Essential for personalization. If the user asks in Hindi, prioritize videos linked to "Hindi" channels.';

-- Your Selected Tech Reviewers
INSERT INTO mobile_specs.lookup_youtube_channels (channel_name, channel_url, verified, country, language) VALUES
-- International
('Marques Brownlee (MKBHD)', 'https://www.youtube.com/@mkbhd', TRUE, 'USA', 'English'),
('Mrwhosetheboss', 'https://www.youtube.com/@Mrwhosetheboss', TRUE, 'UK', 'English'),
('JerryRigEverything', 'https://www.youtube.com/@JerryRigEverything', TRUE, 'USA', 'English'),

-- Indian - English
('Trakin Tech English', 'https://www.youtube.com/@TrakinTechEnglish', TRUE, 'India', 'English'),
('TechWiser', 'https://www.youtube.com/@TechWiser', TRUE, 'India', 'English'),
('TechBar', 'https://www.youtube.com/@TechBar', TRUE, 'India', 'English'),
('Beebom', 'https://www.youtube.com/@Beebom', TRUE, 'India', 'English'),
('Sillycons', 'https://www.youtube.com/@Sillycons', TRUE, 'India', 'English'),
('MobiScrub', 'https://www.youtube.com/@MobiScrub', TRUE, 'India', 'English'),

-- Indian - Hindi
('Trakin Tech', 'https://www.youtube.com/@TrakinTech', TRUE, 'India', 'Hindi'),
('Technical Guruji', 'https://www.youtube.com/@TechnicalGuruji', TRUE, 'India', 'Hindi'),
('Techburner', 'https://www.youtube.com/@Techburner', TRUE, 'India', 'Hindi'),
('MobiScrub Hindi', 'https://www.youtube.com/@MobiScrubHindi', TRUE, 'India', 'Hindi'),
('Gyan Therapy', 'https://www.youtube.com/@GyanTherapy', TRUE, 'India', 'Hindi'),
('Rajiv Makhni', 'https://www.youtube.com/@rajivmakhni', TRUE, 'India', 'Hindi/English'),
('Technology Gyan', 'https://www.youtube.com/@TechnologyGyan', TRUE, 'India', 'Hindi')
ON CONFLICT (channel_url) DO NOTHING;

-- Step 23.3: Main YouTube Videos Table
CREATE TABLE mobile_specs.youtube_videos (
    video_id SERIAL PRIMARY KEY,
    model_id INTEGER NOT NULL,
    video_type_id INTEGER NOT NULL,
    channel_id INTEGER NOT NULL,
    
    -- YouTube Video Info
    youtube_video_id VARCHAR(20) NOT NULL UNIQUE,  -- The "dQw4w9WgXcQ" part of YouTube URL
    video_title VARCHAR(200) NOT NULL,
    video_description TEXT,
    thumbnail_url VARCHAR(500),
    
    -- Video Metadata
    duration_seconds INTEGER,  -- Video length in seconds
    published_date DATE NOT NULL,
    view_count INTEGER,
    like_count INTEGER,
    
    -- Display Settings
    is_featured BOOLEAN DEFAULT FALSE,  -- Featured videos for preview (limit 2-3 on preview page)
    display_order SMALLINT DEFAULT 0,  -- For custom ordering
    
    -- Admin
    is_approved BOOLEAN DEFAULT TRUE,  -- For moderation if needed
    added_by VARCHAR(50),  -- Admin username who added the video
    notes TEXT,  -- Internal notes about the video
    
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    
    -- Foreign Keys
    CONSTRAINT fk_videos_phone 
        FOREIGN KEY (model_id) 
        REFERENCES mobile_specs.phones(model_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_videos_type 
        FOREIGN KEY (video_type_id) 
        REFERENCES mobile_specs.lookup_video_types(video_type_id)
        ON DELETE RESTRICT
        ON UPDATE CASCADE,
    
    CONSTRAINT fk_videos_channel 
        FOREIGN KEY (channel_id) 
        REFERENCES mobile_specs.lookup_youtube_channels(channel_id)
        ON DELETE RESTRICT
        ON UPDATE CASCADE,
    
    -- Constraints
    CONSTRAINT chk_youtube_video_id CHECK (LENGTH(youtube_video_id) = 11),  -- YouTube IDs are always 11 characters
    CONSTRAINT chk_duration CHECK (duration_seconds > 0 AND duration_seconds <= 86400),  -- Max 24 hours
    CONSTRAINT chk_view_count CHECK (view_count >= 0),
    CONSTRAINT chk_like_count CHECK (like_count >= 0),
    CONSTRAINT chk_videos_display_order CHECK (display_order >= 0 AND display_order <= 9999)
);

-- Trigger for auto-updating updated_at
CREATE TRIGGER set_youtube_videos_timestamp
    BEFORE UPDATE ON mobile_specs.youtube_videos
    FOR EACH ROW
    EXECUTE FUNCTION trigger_set_timestamp();

-- TABLE: mobile_specs.youtube_videos
COMMENT ON TABLE mobile_specs.youtube_videos IS 
'ENTITY: Central repository for curated YouTube content linked to specific phones.
 RELATIONSHIP: One-to-Many (One Phone -> Many Videos).
 EXAMPLES: "Galaxy S24 Ultra" -> "MKBHD Review" AND "JerryRigEverything Teardown".
 GOVERNANCE: MODERATED.
 - CRITICAL CONTEXT: 
   - This table powers the "Reviews" tab. 
   - It is NOT an auto-scraped dump; it implies curation (hence "is_approved").
   - Using the "youtube_video_id" allows embedding players directly in the UI without heavy video hosting.
 - AI USAGE: 
   - "Show me a camera test for this": Filter by video_type="Camera Test".
   - "Watch a Hindi review": Join with "lookup_youtube_channels" and filter by language="Hindi".
   - "Is it durable?": Prioritize videos from "JerryRigEverything" (channel_id) or type="Durability Test".';

-- COLUMNS
COMMENT ON COLUMN mobile_specs.youtube_videos.video_id IS 
'DEFINITION: Primary Key. System-generated identifier.';

COMMENT ON COLUMN mobile_specs.youtube_videos.model_id IS 
'DEFINITION: Foreign Key to the specific phone model.';

COMMENT ON COLUMN mobile_specs.youtube_videos.video_type_id IS 
'DEFINITION: Foreign Key to the video category (Review, Unboxing, etc.).';

COMMENT ON COLUMN mobile_specs.youtube_videos.channel_id IS 
'DEFINITION: Foreign Key to the content creator.
 AI LOGIC: Enables "Source Authority" ranking. (MKBHD > Random User).';

COMMENT ON COLUMN mobile_specs.youtube_videos.youtube_video_id IS 
'DEFINITION: The 11-character unique YouTube identifier (e.g., "dQw4w9WgXcQ").
 CONSTRAINT: Must be exactly 11 chars.
 USAGE: Used to construct the embed URL: https://www.youtube.com/embed/{id}';

COMMENT ON COLUMN mobile_specs.youtube_videos.is_featured IS 
'DEFINITION: Boolean flag for "Editor''s Choice".
 UI LOGIC: 
 - These videos appear at the top of the list or on the main product summary card.
 - Use for the most comprehensive/high-quality review available.';

COMMENT ON COLUMN mobile_specs.youtube_videos.published_date IS 
'DEFINITION: The date the video went live.
 AI LOGIC: 
 - "Freshness Factor": Penalize reviews older than 1 year for current buying advice.
 - Important for "Long-term Review" classification (should be > 3 months after launch).';

-- Indexes
CREATE INDEX idx_videos_model ON mobile_specs.youtube_videos(model_id);
CREATE INDEX idx_videos_type ON mobile_specs.youtube_videos(video_type_id);
CREATE INDEX idx_videos_channel ON mobile_specs.youtube_videos(channel_id);
CREATE INDEX idx_videos_published ON mobile_specs.youtube_videos(published_date DESC);
CREATE INDEX idx_videos_featured ON mobile_specs.youtube_videos(is_featured) WHERE is_featured = TRUE;
CREATE INDEX idx_videos_approved ON mobile_specs.youtube_videos(is_approved) WHERE is_approved = TRUE;
CREATE INDEX idx_videos_display_order ON mobile_specs.youtube_videos(model_id, display_order, published_date DESC);

-- Verify
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_name IN ('youtube_videos', 'lookup_video_types', 'lookup_youtube_channels')
    AND table_schema = 'mobile_specs'
ORDER BY table_name, ordinal_position;