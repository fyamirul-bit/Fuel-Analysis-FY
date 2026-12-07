# Fuel Analysis Dashboard

Open `index.html` (use the VS Code "Live Server" extension). Upload the weekly report CSV/XLSX in the browser.

Files:
- index.html - page layout
- style.css - styling
- app.js - all logic (upload, weekly/monthly analysis, best Captain/Co-pilot, delay summary)

The weekly chart shows the five latest available Monday-to-Sunday weeks; the table lists all weeks and scrolls vertically after 12 rows. Both use ISO week numbering (for example, November 30–December 6, 2026 is Week 49). Fuel savings are also summarized monthly, quarterly, and yearly using planned burn, actual burn, fuel saved, and savings percentage. The quarterly chart compares planned and actual fuel burn in kg; the yearly doughnut breaks down the latest reporting year, while the yearly table retains all years.

Use **Export analysis to PDF** to open the browser print dialog with the analysis only; choose **Save as PDF** (or the device's equivalent). The PDF includes the charts and full tables, but not the upload controls or filters.

Use **Manage uploaded reports** to remove individual imported files. Flights duplicated in another retained report stay in the dashboard. Data stored before upload tracking was added is grouped as “Previously stored flights (source unknown)”.

Uploaded data stays in the browser and is not sent to a server. Use **Download view-only HTML** to create a self-contained dashboard copy that recipients can filter by aircraft and month but cannot edit through the UI. The downloaded file embeds all stored flight records; share it only with intended recipients. Do not commit CSV/XLSX files (blocked by .gitignore).
