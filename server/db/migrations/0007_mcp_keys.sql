CREATE TABLE "mcp_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"private_access" text DEFAULT 'none' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "page_content" ADD COLUMN "mcp" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace" ADD COLUMN "mcp_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_keys" ADD CONSTRAINT "mcp_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_keys_token" ON "mcp_keys" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "mcp_keys_user" ON "mcp_keys" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "workspace" DROP COLUMN "mcp_key_hash";--> statement-breakpoint
ALTER TABLE "workspace" DROP COLUMN "mcp_key_created_at";--> statement-breakpoint
ALTER TABLE "workspace" DROP COLUMN "mcp_last_used_at";