# Manhwa Tracker

A private reading list for manhwa. Plain HTML, CSS and JavaScript, hosted on GitHub Pages.
Logins and lists are stored in Supabase, and title details come from AniList and Kitsu.
Newest chapter numbers come from MangaUpdates.

- `index.html`, `styles.css`, `app.js`: the site
- `config.js`: public Supabase address and publishable key
- `latest-chapter.js`: the Supabase Edge Function that looks up newest chapters
- `schema.sql`: database setup, run once in the Supabase SQL Editor
