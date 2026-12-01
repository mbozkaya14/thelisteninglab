# The Listening Lab

A listening practice site for preparation class students. Students open lessons straight away, with no account. Teachers sign up to publish their own lessons under their own name. Every teacher can view everyone's lessons, but only the author can edit a lesson.

The site runs on **GitHub Pages** (free hosting) and **Supabase** (teacher accounts, database and audio storage).

## How a lesson works

1. **Monitor mode.** The student plays the recording with the seek bar locked, as in real life, and answers comprehension questions.
2. The answers are graded **on the server**, so the answer key never reaches the student's browser.
3. When the student reaches the lesson's pass mark, **Microscope mode** opens: the transcript appears with highlighted phrases. Selecting a phrase jumps the audio to that moment and shows a language note.

## For students (no account)

- Every published lesson, with its level and the teacher who wrote it
- Filters by level and by teacher
- Progress saved in their own browser: lessons passed, best scores and attempts. A lesson they've passed stays unlocked when they come back. Clearing browsing data, or switching device, starts them over.
- **Sound drills**: The Ear Witness (redacted transcript) and The Decoder (reduced forms such as *gonna* and *shoulda*)

## For teachers (account needed)

- **Teacher library**: your lessons, or every teacher's, with each lesson's status, number of attempts and pass rate
- **Your own lessons**: create, edit, publish and delete them. Upload an MP3, write questions, choose the correct answers and a pass mark, add the transcript, and time each language note with "Use current time". Lessons stay as drafts until you publish them.
- **Other teachers' lessons**: open any of them to see everything, including the answer key and notes, but you can't change them. **Preview** shows a lesson as a student sees it.
- **Your name**: shown on every lesson you make, and you can change it in the library
- **Student view**, to see the site as students do
- **Teacher guide**: the research behind the lessons: how listening works, classroom methods, a material finder, six full articles and an APA reference list

Students take quizzes anonymously, so teachers see totals per lesson (attempts and pass rate), not individual students.

## Setting it up

### 1. Supabase settings

The database, security rules and audio storage are already set up. Two settings in the Supabase dashboard remain:

**a. Tell Supabase where the site lives.** Go to **Authentication → URL Configuration**:
- **Site URL**: your GitHub Pages address, for example `https://your-username.github.io/thelisteninglab/`
- **Redirect URLs**: add the same address

**b. Make sure teachers can receive emails.** Supabase's built-in email sender only delivers to members of your Supabase team, and only a few emails an hour. Choose one:

- **Quicker:** turn off **Confirm email** under **Authentication → Sign In / Providers → Email**. New teachers can sign in straight after signing up. Password-reset emails still need an email service, so reset forgotten passwords from the **Authentication → Users** page.
- **Recommended for later:** connect an email service under **Authentication → Emails → SMTP Settings**. [Resend](https://resend.com/docs/send-with-supabase-smtp) and [Brevo](https://help.brevo.com/hc/en-us/articles/7924908994450-Send-transactional-emails-using-Brevo-SMTP) both have free plans.

### 2. Publish on GitHub Pages

1. Upload all the files to your GitHub repository, keeping the `css`, `js` and `supabase` folders.
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to *Deploy from a branch*, choose `main` and `/ (root)`, then click **Save**.
4. After a minute or two the site is live at `https://<your-username>.github.io/<repository-name>/`.

### 3. Share it

- **Students**: give them the site address. Nothing else is needed.
- **Teachers**: they choose **Teacher sign in → Create account**.

## How the data is protected

- Every table uses Supabase row level security.
- Visitors without an account can read only published lessons. They can't see drafts, answer keys, transcripts or the results table.
- Quizzes are graded by a database function. The transcript and notes are sent only after a pass.
- Teachers can read every lesson, but the database lets them change, publish or delete only lessons they created. Ownership and the author's name are set by the database, so they can't be faked from the browser.
- Lesson audio sits in a private storage bucket. Published lessons' audio plays through links that expire after three hours. Only a lesson's author can replace or delete its audio.
- The key in `js/config.js` is Supabase's public key and is meant to be published. It gives no access beyond what the security rules allow.
- **Anyone who finds the site can create a teacher account and publish lessons.** If that becomes a problem, the site can be changed so that new teachers need approval first.

`supabase/schema.sql` holds the full database setup, so you can recreate it in a new Supabase project if needed.

## Customising

- **Colours and fonts**: the variables at the top of `css/style.css` (`--blue`, `--coral`, `--hl` and others). Light and dark themes both come from the same variables.
- **Material finder suggestions**: the `recFor()` function in `js/app.js`.
- **References**: the `REFS` list near the end of `js/app.js`.

## Main sources

Built on the work of David Nunan, Jack C. Richards, Michael Rost, Larry Vandergrift and Christine Goh. The full APA reference list is in the Teacher guide.

## Licence

No licence has been chosen yet. To let others reuse the material, add a `LICENSE` file. [Creative Commons BY 4.0](https://creativecommons.org/licenses/by/4.0/) is a common choice for teaching resources.
