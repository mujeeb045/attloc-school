CREATE TYPE "public"."document_type_status" AS ENUM('active', 'off');--> statement-breakpoint
CREATE TYPE "public"."file_kind" AS ENUM('logo', 'photo', 'receipt', 'import', 'export', 'attachment', 'leave_document', 'student_document', 'invoice', 'backup');--> statement-breakpoint
CREATE TABLE "admission_document_type" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_sensitive" boolean DEFAULT false NOT NULL,
	"is_required" boolean DEFAULT false NOT NULL,
	"sort_order" integer NOT NULL,
	"status" "document_type_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "admission_document_type_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "admission_document_type" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "file" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"kind" "file_kind" NOT NULL,
	"storage_key" text NOT NULL,
	"name" text,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"checksum" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "file_school_id_key" UNIQUE("school_id","id")
);
--> statement-breakpoint
ALTER TABLE "file" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "student_document" (
	"id" uuid PRIMARY KEY NOT NULL,
	"school_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"document_type_id" uuid NOT NULL,
	"received" boolean DEFAULT false NOT NULL,
	"received_on" date,
	"file_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "student_document" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "admission_document_type" ADD CONSTRAINT "admission_document_type_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "file" ADD CONSTRAINT "file_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_document" ADD CONSTRAINT "student_document_school_id_school_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."school"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_document" ADD CONSTRAINT "student_document_student_fk" FOREIGN KEY ("school_id","student_id") REFERENCES "public"."student"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_document" ADD CONSTRAINT "student_document_type_fk" FOREIGN KEY ("school_id","document_type_id") REFERENCES "public"."admission_document_type"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "student_document" ADD CONSTRAINT "student_document_file_fk" FOREIGN KEY ("school_id","file_id") REFERENCES "public"."file"("school_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "admission_document_type_name_key" ON "admission_document_type" USING btree ("school_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "file_storage_key" ON "file" USING btree ("storage_key");--> statement-breakpoint
CREATE UNIQUE INDEX "student_document_key" ON "student_document" USING btree ("student_id","document_type_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "admission_document_type" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "admission_document_type" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "file" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "file" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "student_document" AS PERMISSIVE FOR ALL TO "attloc_app" USING (school_id = nullif(current_setting('app.school_id', true), '')::uuid) WITH CHECK (school_id = nullif(current_setting('app.school_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "platform_access" ON "student_document" AS PERMISSIVE FOR ALL TO "attloc_platform" USING (true) WITH CHECK (true);