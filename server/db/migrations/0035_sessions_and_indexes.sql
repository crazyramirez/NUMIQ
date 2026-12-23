ALTER TABLE `users` ADD `sessions_valid_from` bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `bank_tx_payment_idx` ON `bank_transactions` (`payment_id`);--> statement-breakpoint
CREATE INDEX `bank_tx_expense_idx` ON `bank_transactions` (`expense_id`);--> statement-breakpoint
CREATE INDEX `bank_tx_sale_idx` ON `bank_transactions` (`sales_document_id`);--> statement-breakpoint
CREATE INDEX `expenses_recurring_idx` ON `expenses` (`recurring_id`);--> statement-breakpoint
CREATE INDEX `expenses_file_idx` ON `expenses` (`file_id`);--> statement-breakpoint
CREATE INDEX `files_linked_idx` ON `files` (`company_id`,`linked_type`,`linked_id`);--> statement-breakpoint
CREATE INDEX `sales_number_idx` ON `sales_documents` (`company_id`,`number`);--> statement-breakpoint
CREATE INDEX `sales_source_idx` ON `sales_documents` (`source_id`);--> statement-breakpoint
CREATE INDEX `sales_rectifies_idx` ON `sales_documents` (`rectifies_id`);--> statement-breakpoint
CREATE INDEX `sales_recurring_idx` ON `sales_documents` (`recurring_id`);--> statement-breakpoint
CREATE INDEX `sales_file_idx` ON `sales_documents` (`file_id`);