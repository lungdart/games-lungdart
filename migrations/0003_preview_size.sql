-- Pixel size of the game's preview.png, read when a publish finishes. Link-preview crawlers want it.
ALTER TABLE games ADD COLUMN preview_w INTEGER;
ALTER TABLE games ADD COLUMN preview_h INTEGER;
