# Firefly Fuel Analysis

The static dashboard uses Firebase Authentication for email/password sign-in, email verification, and password resets. Supabase PostgreSQL stores the shared flight data. Firebase users do not need to register again.

Any verified Firebase account can read and export the shared dashboard. Only Firebase UIDs listed in Supabase's `fuel_admins` table can upload, delete, or clear reports. Anyone who discovers the site can register and view the dataset, so only use this access policy if that is acceptable.

## Set up Firebase Authentication and Supabase

1. In Firebase Console, enable **Email/Password** under **Authentication → Sign-in method** and authorize the GitHub Pages host. The Firebase web configuration is in `firebase-config.js`.
2. In Supabase, configure Firebase as a **Third-Party Auth** provider using Firebase project ID `fyfuelanalysisv2`. This lets Supabase verify Firebase ID tokens; users still sign in through the existing Firebase forms.
3. In the Supabase **SQL Editor**, run the full contents of `supabase-schema.sql`. It creates the flight/source tables, administrator check, row-level security policies, and realtime publication entries.
4. In Firebase Console, open **Authentication → Users** and copy the UID for the account that should manage dashboard data. In Supabase **SQL Editor**, insert it:

   ```sql
   insert into public.fuel_admins (firebase_uid)
   values ('YOUR_FIREBASE_UID');
   ```

   Replace the placeholder with the Firebase UID. Only add trusted administrators. The client cannot add or change administrator records.
5. `supabase-config.js` contains the Supabase Project URL and publishable key for this project. A publishable key is intended for browser code; never place a Supabase `service_role` key or database password in the site.
6. Publish the site files to GitHub Pages. Include `firefly-logo.png` and `firefly-aircraft.png` in the repository root alongside `index.html`; GitHub Pages paths are case-sensitive. After a verified user signs in, the dashboard reads from Supabase; the configured administrator gets upload/manage controls.

The first administrator sign-in copies existing browser-cached dashboard data into Supabase if the Supabase tables are empty. If the browser cache is empty, sign in as an administrator and upload the saved merged CSV backup. Keep Firebase and its data until you verify the Supabase dashboard has the expected flights. Importing the merged CSV preserves flight records, but not the original per-upload report history.

## Data and reports

Supabase stores each flight record and upload source separately in `fuel_flights` and `fuel_sources`. Row-level security checks the verified Firebase ID token; verified accounts can read, and only Firebase UIDs in `fuel_admins` can write. The app subscribes to Supabase Realtime for shared updates.

Crew rankings and monthly crew leaders use average net fuel saved per flight (kg), with the configured minimum-flight threshold; crew rows whose displayed name is `#N/A` are excluded from rankings. The weekly chart shows the ten latest available Monday-to-Sunday weeks; the table lists all weeks and scrolls vertically after 12 rows. Both use ISO week numbering (for example, November 30–December 6, 2026 is Week 49). Fuel savings are also summarized monthly, quarterly, and yearly using planned burn, actual burn, fuel saved, and savings percentage. The quarterly chart compares planned and actual fuel burn in kg; the yearly doughnut breaks down the latest reporting year, while the yearly table retains all years.

Use **Export analysis to PDF** to open the browser print dialog with the analysis only; choose **Save as PDF** (or the device's equivalent). The PDF includes the charts and full tables, but not the upload controls or filters. The weekly fuel savings dashboard also has **Export PDF** and **Export PNG image** buttons to save just that dashboard section.

Use **Manage uploaded reports** to see the total number of unique stored flights and remove individual imported files. Flights duplicated in another retained report stay in the dashboard. Stored flights without a matching upload record are grouped as “Previously stored flights (source unknown)” so they remain visible and manageable.

The dashboard also keeps a best-effort cache in the current browser; Supabase remains the shared source of truth. If browser storage is full, shared changes can still save, and the dashboard displays a cache warning. Use **Sync** in the header to reload the latest shared data without refreshing the page. Use **Download view-only HTML** to create a self-contained dashboard copy recipients can filter by aircraft and month but cannot edit through the UI. The downloaded file embeds flight data; share it only with intended recipients. Do not commit CSV/XLSX files (blocked by `.gitignore`).

## Project files

- `index.html` - page layout and Firebase/Supabase SDK loading
- `style.css` - dashboard and authentication styling
- `app.js` - Firebase Authentication, Supabase persistence, uploads, and analysis
- `firebase-config.js` - public Firebase web configuration
- `supabase-config.js` - public Supabase URL and publishable key
- `supabase-schema.sql` - Supabase tables, row-level security, admin function, and realtime setup
- `firefly-logo.png`, `firefly-logo-orange.png`, and `firefly-aircraft.png` - Firefly logos and aircraft header image
- `firestore.rules` - legacy Firestore rules; not used by the Supabase-backed dashboard
