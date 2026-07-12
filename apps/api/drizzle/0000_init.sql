CREATE TABLE "audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"details" jsonb,
	"ts" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "message_attempts" (
	"fingerprint" text PRIMARY KEY NOT NULL,
	"queue_id" uuid NOT NULL,
	"redrive_attempts" integer DEFAULT 0 NOT NULL,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quarantine" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"queue_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"body" text NOT NULL,
	"reason" text NOT NULL,
	"attempts" integer NOT NULL,
	"job_id" uuid,
	"status" text DEFAULT 'held' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "queue_depth_samples" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"queue_id" uuid NOT NULL,
	"main_depth" integer NOT NULL,
	"dlq_depth" integer NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "queues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"main_queue_url" text NOT NULL,
	"dlq_url" text NOT NULL,
	"auto_redrive" boolean DEFAULT false NOT NULL,
	"redrive_rate_per_sec" integer DEFAULT 5 NOT NULL,
	"dlq_alarm_depth" integer DEFAULT 25 NOT NULL,
	"quarantine_after_attempts" integer DEFAULT 2 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "queues_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "redrive_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"dlq_message_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"action" text NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "redrive_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"queue_id" uuid NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"requested_by" text NOT NULL,
	"rate_per_sec" integer NOT NULL,
	"total_estimate" integer DEFAULT 0 NOT NULL,
	"redriven" integer DEFAULT 0 NOT NULL,
	"quarantined" integer DEFAULT 0 NOT NULL,
	"skipped" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "runtime_status" (
	"component" text PRIMARY KEY NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"details" jsonb
);
--> statement-breakpoint
ALTER TABLE "message_attempts" ADD CONSTRAINT "message_attempts_queue_id_queues_id_fk" FOREIGN KEY ("queue_id") REFERENCES "public"."queues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quarantine" ADD CONSTRAINT "quarantine_queue_id_queues_id_fk" FOREIGN KEY ("queue_id") REFERENCES "public"."queues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quarantine" ADD CONSTRAINT "quarantine_job_id_redrive_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."redrive_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "queue_depth_samples" ADD CONSTRAINT "queue_depth_samples_queue_id_queues_id_fk" FOREIGN KEY ("queue_id") REFERENCES "public"."queues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "redrive_events" ADD CONSTRAINT "redrive_events_job_id_redrive_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."redrive_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "redrive_jobs" ADD CONSTRAINT "redrive_jobs_queue_id_queues_id_fk" FOREIGN KEY ("queue_id") REFERENCES "public"."queues"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_quarantine_queue" ON "quarantine" USING btree ("queue_id","status");--> statement-breakpoint
CREATE INDEX "idx_samples_queue_ts" ON "queue_depth_samples" USING btree ("queue_id","ts");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_journal_step" ON "redrive_events" USING btree ("job_id","dlq_message_id","action");--> statement-breakpoint
CREATE INDEX "idx_journal_job" ON "redrive_events" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "idx_jobs_queue" ON "redrive_jobs" USING btree ("queue_id","created_at");