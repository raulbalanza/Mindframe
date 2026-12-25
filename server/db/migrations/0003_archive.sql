ALTER TABLE "pages" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "archived_by" uuid;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "archive_root_id" uuid;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "archive_hierarchy" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_archived_by_users_id_fk" FOREIGN KEY ("archived_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pages_archive_root" ON "pages" USING btree ("archive_root_id");