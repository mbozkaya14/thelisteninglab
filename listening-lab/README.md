# The Listening Lab

A listening practice site for preparation class students. Students open lessons straight away, with no account, in Turkish or English. Teachers sign up, are approved by the site's admin, and publish lessons under their own name. Every teacher can view and copy everyone's lessons, but only the author can edit a lesson.

The site runs on **GitHub Pages** (free hosting) and **Supabase** (teacher accounts, database and file storage).

## How a lesson works

1. **Before listening.** An optional picture and a few lines of context. Students predict three words they expect to hear.
2. **Monitor mode.** The recording plays with the seek bar locked, as in real life, and students answer comprehension questions. Answers are graded **on the server**, so the answer key never reaches their browser.
3. **Listening log.** After passing, students say where they lost track (too fast, an unknown word, the accent, lost focus, words ran together) and can add a comment. It's anonymous.
4. **Microscope mode.** The transcript opens with highlighted phrases. Selecting one replays that moment and shows a language note. Students can record themselves saying the phrase and compare. The recording never leaves their device. They also see which of their predicted words appeared.
5. **Gap fill.** Made automatically from the transcript: small words such as *to, and, can, have* are blanked out, and students listen and type them.
6. **Practice tools.** In Microscope and Gap fill, students can slow the audio to 0.85× or 0.75×, jump back 5 seconds, or loop the last 5 seconds.

## For students (no account)

- Published lessons, grouped into **units** when teachers have made collections, with filters by level and teacher
- **Turkish or English** for all instructions and buttons. The site follows the browser's language, and the switch is in the top bar.
- Progress saved in their own browser: lessons passed, best scores and attempts. Clearing browsing data, or switching device, starts them over.
- **Sound drills**: The Ear Witness and The Decoder

## For teachers

- **Teacher library**: your lessons, or every teacher's, with attempts and pass rate for each
- **Lesson editor**: audio, a pre-listening picture and context, questions with a pass mark, transcript, and timed language notes
- **Results** on each lesson's page: for every question, how many students chose each answer, plus a summary of the listening logs and the latest comments
- **Make a copy**: copy any lesson, including another teacher's, into your own drafts and adapt it. The copy credits the original author.
- **Collections**: group lessons into units such as "Week 3: lectures and signposting". A collection can include any teacher's published lessons. Published collections appear as units for students.
- **Teacher guide**: the research behind the lessons

The teacher area is in English.

### Approval (admin)

The first teacher account is the **admin**. Every new teacher account starts as **pending**: it can sign in, but can't add lessons. The admin approves accounts on the **Teachers** page, which shows a count when someone is waiting. Suspending a teacher hides their lessons and collections from students and stops them editing. Nothing is deleted, and approving them again restores everything.

## Setting it up

### 1. Tell Supabase where the site lives

In the Supabase dashboard, go to **Authentication → URL Configuration**:
- **Site URL**: your GitHub Pages address, for example `https://your-username.github.io/thelisteninglab/`
- **Redirect URLs**: add the same address

### 2. Set up an email sender

Supabase's built-in email sender only delivers to members of your Supabase team, and only a few emails an hour. To send confirmation and password-reset emails to other teachers, connect your own sender. This example uses Resend, which has a free plan:

1. Create an account at [resend.com](https://resend.com).
2. **Add a domain** you own (for example `yourschool.com`) and add the DNS records Resend shows you at your domain provider. Resend confirms the domain once the records are found, usually within an hour.
3. Create an **API key**.
4. In Supabase, go to **Authentication → Emails → SMTP Settings** and turn on **Enable custom SMTP**:
   - Sender email: an address on your domain, such as `no-reply@yourschool.com`
   - Sender name: `The Listening Lab`
   - Host: `smtp.resend.com` · Port: `465` · Username: `resend` · Password: your API key
5. Save. Then, under **Authentication → Rate Limits**, raise the email limit if needed (it starts at 30 an hour).

Resend's own guide: [Send with Supabase SMTP](https://resend.com/docs/send-with-supabase-smtp). Brevo works the same way and doesn't need your own domain to get started.

**No domain yet?** Turn off **Confirm email** under **Authentication → Sign In / Providers → Email**. New teachers can then sign in straight away, and you still approve them before they can add lessons. Password-reset emails won't reach them, though: reset forgotten passwords from the **Authentication → Users** page.

### 3. Publish on GitHub Pages

1. Upload all the files to your repository, keeping the `css`, `js` and `supabase` folders.
2. Go to **Settings → Pages**, set **Source** to *Deploy from a branch*, choose `main` and `/ (root)`, then click **Save**.

### 4. Share it

- **Students**: give them the site address.
- **Teachers**: they choose **Teacher sign in → Create account**, then wait for your approval.

## How the data is protected

- Every table uses Supabase row level security.
- Students without an account can read only published lessons and collections by approved teachers. They can't see drafts, answer keys, transcripts, results or listening logs.
- Quizzes are graded by a database function. The transcript and notes are sent only after a pass.
- Quiz answers and listening logs are stored without any student identity. Only approved teachers can read them.
- Teachers can read every lesson and collection, but the database lets them change only their own. Ownership, author names and copy credits are set by the database.
- Only the admin can approve or suspend teachers, and the admin can't suspend themselves.
- Lesson files sit in a private storage bucket. Published lessons' audio and pictures load through links that expire after three hours.
- The key in `js/config.js` is Supabase's public key and is meant to be published.

`supabase/schema.sql` holds the full database setup, so you can recreate it in a new Supabase project if needed.

## Customising

- **Colours and fonts**: the variables at the top of `css/style.css`.
- **Student-facing text in both languages**: `js/i18n.js`. Every phrase has an English and a Turkish version.
- **Words used for the gap fill**: the `FUNC` list in `js/app.js`.
- **Material finder suggestions**: the `recFor()` function in `js/app.js`.

## Main sources

Built on the work of David Nunan, Jack C. Richards, Michael Rost, Larry Vandergrift and Christine Goh. The full APA reference list is in the Teacher guide.

## Licence

No licence has been chosen yet. To let others reuse the material, add a `LICENSE` file. [Creative Commons BY 4.0](https://creativecommons.org/licenses/by/4.0/) is a common choice for teaching resources.
