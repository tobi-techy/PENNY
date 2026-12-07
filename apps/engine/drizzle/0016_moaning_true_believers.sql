CREATE TABLE "age_proofs" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"challenge" text NOT NULL,
	"did" text NOT NULL,
	"upper" text NOT NULL,
	"account" text,
	"range_lower" text,
	"range_upper" text,
	"min_age" integer DEFAULT 18 NOT NULL,
	"reason" text,
	"expires_at" timestamp with time zone NOT NULL,
	"valid_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "age_proofs" ADD CONSTRAINT "age_proofs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "age_proofs_challenge_uq" ON "age_proofs" USING btree ("challenge");--> statement-breakpoint
CREATE INDEX "age_proofs_user_idx" ON "age_proofs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "age_proofs_open_idx" ON "age_proofs" USING btree ("state","expires_at");