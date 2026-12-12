
-- Suppliers that charge a card on file when an order is submitted.
UPDATE "Supplier" SET "fundingType" = 'CARD_AUTO_BILLING' WHERE "code" IN ('printful', 'printify', 'prodigi');

