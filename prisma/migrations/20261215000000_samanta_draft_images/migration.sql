-- Catalogue photos sent by Samanta: the catalogue items whose photo a reply proposes.
-- In shadow mode the photos go out when a person approves the draft; in automatic mode
-- they are recorded with the reply that sent them. At most 3 per reply.
-- Additive: existing drafts get an empty list.
ALTER TABLE "samanta_drafts" ADD COLUMN "imageItemIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "samanta_drafts" ADD CONSTRAINT "samanta_drafts_image_items_check" CHECK (cardinality("imageItemIds") <= 3);
