ALTER TABLE "revisions" ADD COLUMN "mcp" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sections" ADD COLUMN "mcp_access" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "mcp_key_hash" text;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "mcp_key_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "mcp_last_used_at" timestamp with time zone;