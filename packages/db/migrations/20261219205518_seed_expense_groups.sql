-- System reference rows: expense groups. Every organisation's categories point at them.
-- A later change to a group is a new migration, not an edit of this one.
INSERT INTO "expense_group" ("code", "name_en", "name_es", "name_el", "name_de", "sort_order", "type") VALUES
	('rent', 'Rent & Leasing', 'Alquiler y Leasing', 'Ενοίκιο & Leasing', 'Miete & Leasing', 1, 'operating_expense'),
	('utilities', 'Utilities', 'Servicios', 'Κοινόχρηστα', 'Nebenkosten', 2, 'operating_expense'),
	('telecom', 'Telecommunications', 'Telecomunicaciones', 'Τηλεπικοινωνίες', 'Telefon & Internet', 3, 'operating_expense'),
	('office_supplies', 'Office Supplies & Materials', 'Material de oficina', 'Αναλώσιμα γραφείου', 'Büromaterial', 4, 'operating_expense'),
	('software', 'Software & Subscriptions', 'Software y suscripciones', 'Λογισμικό & συνδρομές', 'Software & Abos', 5, 'operating_expense'),
	('hardware', 'Hardware & Equipment', 'Equipos y hardware', 'Εξοπλισμός & hardware', 'Hardware & Geräte', 6, 'operating_expense'),
	('professional_services', 'Professional Services', 'Servicios profesionales', 'Επαγγελματικές υπηρεσίες', 'Beratung & Buchhaltung', 7, 'operating_expense'),
	('marketing', 'Marketing & Advertising', 'Marketing y publicidad', 'Διαφήμιση & marketing', 'Werbung & Marketing', 8, 'operating_expense'),
	('travel', 'Travel', 'Viajes', 'Ταξίδια', 'Reisekosten', 9, 'operating_expense'),
	('transport', 'Local Transport', 'Transporte', 'Μεταφορικά', 'Fahrtkosten', 10, 'operating_expense'),
	('insurance', 'Insurance', 'Seguros', 'Ασφάλιστρα', 'Versicherungen', 11, 'operating_expense'),
	('meals_entertainment', 'Meals & Entertainment', 'Comidas y entretenimiento', 'Γεύματα & φιλοξενία', 'Bewirtung', 12, 'operating_expense'),
	('bank_fees', 'Bank & Financial Fees', 'Comisiones bancarias', 'Τραπεζικά έξοδα', 'Bankgebühren', 13, 'operating_expense'),
	('training', 'Training & Education', 'Formación', 'Εκπαίδευση', 'Fortbildung', 14, 'operating_expense'),
	('taxes_contributions', 'Taxes & Social Contributions', 'Impuestos y contribuciones', 'Φόροι & εισφορές', 'Steuern & Beiträge', 15, 'other'),
	('other', 'Other Expenses', 'Otros gastos', 'Λοιπά έξοδα', 'Sonstige Ausgaben', 16, 'other'),
	('salaries', 'Salaries', 'Salarios', 'Μισθοί', 'Gehälter', 17, 'operating_expense'),
	('employee_benefits', 'Employee Benefits', 'Beneficios para empleados', 'Παροχές εργαζομένων', 'Mitarbeiter-Leistungen', 18, 'operating_expense'),
	('repairs_maintenance', 'Repairs & Maintenance', 'Reparaciones y mantenimiento', 'Επισκευή & συντήρηση', 'Reparatur & Wartung', 19, 'operating_expense'),
	('purchases', 'Purchases & Inventory', 'Compras e inventario', 'Αγορές & απόθεμα', 'Einkäufe & Lager', 20, 'purchase');
