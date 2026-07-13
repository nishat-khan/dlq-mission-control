CREATE TABLE "entity_messages" (
	"queue_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"entity_key" text NOT NULL,
	"state" text DEFAULT 'blocking' NOT NULL,
	"error_code" text,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "summary_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_key" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"blocked_on" jsonb,
	"gaps" jsonb,
	"summary" text,
	"generator" text,
	"error" text,
	"requested_by" text DEFAULT 'operator' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "entity_messages" ADD CONSTRAINT "entity_messages_queue_id_queues_id_fk" FOREIGN KEY ("queue_id") REFERENCES "public"."queues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_entity_msg" ON "entity_messages" USING btree ("queue_id","fingerprint");--> statement-breakpoint
CREATE INDEX "idx_entity_msg_key" ON "entity_messages" USING btree ("entity_key","state");--> statement-breakpoint
CREATE INDEX "idx_summary_tasks_state" ON "summary_tasks" USING btree ("state","created_at");