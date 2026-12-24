# Kuldeep’s Worksheet (TypeScript + Supabase + Google Drive)

Clean TypeScript + Vite project jisme PDF files free **Google Apps Script** ke through aapke private Google Drive (`Kuldeep Quotes / <Site Name>`) mein save hoti hain, aur unka link Supabase ke `kw_pdfs.pdf_path` column mein store hota hai.

## Setup Steps

### 1. Supabase SQL
Supabase Dashboard → **SQL Editor** mein `supabase/schema.sql` run karein (is se `kw_pdfs.pdf_path` column, `text` IDs, aur RLS policies set ho jayengi).

### 2. Google Apps Script Deploy (Free PDF Uploader)
1. [script.google.com](https://script.google.com) par jayein → **New project**.
2. `apps-script/Code.gs` ka pura code paste karein aur save karein.
3. Top right **Deploy → New deployment** click karein:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone** *(har request Supabase login token se verify hoti hai, koi unauthorized upload nahi kar sakta)*
4. Google permissions allow karein aur jo **Web app URL** (`https://script.google.com/macros/s/.../exec`) mile, use copy kar lein.
5. `.env` file mein paste karein:
   ```env
   VITE_APPS_SCRIPT_URL=https://script.google.com/macros/s/YOUR_ID/exec
   ```

### 3. Run Locally
```bash
npm install
npm run dev
```

### 4. Production Build (Cloudflare Pages)
- Build command: `npm run build`
- Output directory: `dist`
- Environment variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_APPS_SCRIPT_URL`
