CREATE TABLE "agent_rooms" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"work" text NOT NULL,
	"image" text NOT NULL,
	"state" text NOT NULL,
	"session_id" uuid,
	"heavy" boolean DEFAULT false NOT NULL,
	"in_doubt" boolean DEFAULT false NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agent_rooms_state_known" CHECK ("agent_rooms"."state" IN ('stopped', 'running'))
);
--> statement-breakpoint
ALTER TABLE "agent_rooms" ADD CONSTRAINT "agent_rooms_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_rooms" ADD CONSTRAINT "agent_rooms_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_rooms" ADD CONSTRAINT "agent_rooms_session_id_agent_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."agent_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_rooms_work_key" ON "agent_rooms" USING btree ("project_id","user_id","work");--> statement-breakpoint
CREATE INDEX "agent_rooms_session_idx" ON "agent_rooms" USING btree ("session_id");