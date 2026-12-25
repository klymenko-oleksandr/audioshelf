CREATE TABLE "book_play_limits" (
	"day" date NOT NULL,
	"address_key" text NOT NULL,
	"book_id" uuid NOT NULL,
	"plays" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "book_play_limits_day_address_key_book_id_pk" PRIMARY KEY("day","address_key","book_id"),
	CONSTRAINT "book_play_limits_plays_check" CHECK ("book_play_limits"."plays" >= 0)
);
--> statement-breakpoint
ALTER TABLE "book_play_limits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "book_plays" (
	"book_id" uuid NOT NULL,
	"day" date NOT NULL,
	"plays" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "book_plays_book_id_day_pk" PRIMARY KEY("book_id","day"),
	CONSTRAINT "book_plays_plays_check" CHECK ("book_plays"."plays" >= 0)
);
--> statement-breakpoint
ALTER TABLE "book_plays" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "book_play_limits" ADD CONSTRAINT "book_play_limits_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "book_plays" ADD CONSTRAINT "book_plays_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
REVOKE ALL ON "book_plays", "book_play_limits" FROM anon, authenticated;
