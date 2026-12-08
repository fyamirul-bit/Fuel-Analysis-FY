# Fuel Analysis Dashboard

The dashboard is hosted as a static site on GitHub Pages and uses Firebase Authentication plus Cloud Firestore for shared team data. Register with an email and password, verify the email link, then sign in. Existing users can reset their password from the sign-in form.

Anyone can register with a valid email address. Every verified email/password account can read and export the shared flight data; only a designated administrator can upload, delete, or clear reports. Anyone who discovers the site can register and view the dataset, so only use this access policy if that is acceptable.

## Firebase setup

The Firebase Web app configuration is in `firebase-config.js`. This client config is public by design; Firestore Security Rules, not the config, protect the data.

1. In Firebase Console, enable **Email/Password** under **Authentication → Sign-in method** and authorize the GitHub Pages host. Disable Google sign-in if you do not want that provider available.
2. Create Firestore in Production mode.
3. In **Firestore Database → Rules**, paste the contents of `firestore.rules` and publish. These rules allow any verified Email/Password account to read shared data, but only a manually designated administrator can write. Do not use open/test rules.
4. Register and verify the account you want to make administrator. In **Authentication → Users**, copy its UID. In **Firestore Database → Data**, create a document in the `fuelAnalysisAdmins` collection with that UID as the document ID (add a `role` string field such as `admin`). Create this document from the Firebase Console; client writes to the admin collection are blocked by rules. Reload the dashboard after creating the document.
5. Publish the site files to GitHub Pages. After a verified user signs in, the dashboard loads shared data; the designated administrator gets upload/manage controls.

Firestore stores each flight record and upload source separately under `fuelAnalysis/team`, avoiding a single-document size limit. Existing browser-local records are copied to Firestore the first time the administrator signs in while the shared database is empty. Later, Firestore is the shared source of truth; signed-in dashboard sessions receive live updates.

Files:
- index.html - page layout and Firebase SDK loading
- style.css - styling
- app.js - authentication, cloud persistence, upload, weekly/monthly analysis, crew and delay summaries
- firebase-config.js - public Firebase Web app configuration
- firestore.rules - Firestore rules for verified read access and administrator-only writes

The weekly chart shows the ten latest available Monday-to-Sunday weeks; the table lists all weeks and scrolls vertically after 12 rows. Both use ISO week numbering (for example, November 30–December 6, 2026 is Week 49). Fuel savings are also summarized monthly, quarterly, and yearly using planned burn, actual burn, fuel saved, and savings percentage. The quarterly chart compares planned and actual fuel burn in kg; the yearly doughnut breaks down the latest reporting year, while the yearly table retains all years.

Use **Export analysis to PDF** to open the browser print dialog with the analysis only; choose **Save as PDF** (or the device's equivalent). The PDF includes the charts and full tables, but not the upload controls or filters.

Use **Manage uploaded reports** to remove individual imported files. Flights duplicated in another retained report stay in the dashboard. Data stored before upload tracking was added is grouped as “Previously stored flights (source unknown)”.

The dashboard caches data in the current browser and also stores it in the shared Firestore database. Use **Download view-only HTML** to create a self-contained dashboard copy recipients can filter by aircraft and month but cannot edit through the UI. The downloaded file embeds flight data; share it only with intended recipients. Do not commit CSV/XLSX files (blocked by .gitignore).
