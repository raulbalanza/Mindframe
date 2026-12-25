CREATE TABLE "sections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"position" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "section_id" uuid;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
INSERT INTO "sections" ("name", "position") SELECT 'Workspace', 'a0' FROM "workspace";--> statement-breakpoint
UPDATE "pages" SET "section_id" = (SELECT "id" FROM "sections") WHERE "parent_id" IS NULL AND "access" = 'workspace' AND NOT "is_template";
