CREATE TABLE "data_repairs" (
	"repair_name" text NOT NULL,
	"character_id" uuid NOT NULL,
	"previous" jsonb NOT NULL,
	"new" jsonb NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "data_repairs_repair_name_character_id_pk" PRIMARY KEY("repair_name","character_id")
);
