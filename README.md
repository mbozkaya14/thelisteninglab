# The Listening Lab

A membership-based listening practice site for preparation class students. Students join their class with a code, work through listening lessons, and track their progress. Teachers add lessons, follow every student's scores, and manage classes, all from the browser.

The site runs on **GitHub Pages** (free hosting) and **Supabase** (accounts, database and audio storage).

## How a lesson works

1. **Monitor mode.** The student plays the recording with the seek bar locked, as in real life, and answers comprehension questions.
2. The answers are graded **on the server**, so the answer key never reaches the student's browser.
3. When the student reaches the lesson's pass mark, **Microscope mode** opens: the transcript appears with highlighted phrases. Selecting a phrase jumps the audio to that moment and shows a language note.

## What students get

- Sign-up with a class code from their teacher
- A dashboard with lessons passed, average best score and recent attempts
- Lessons filtered by level (A1–C2), each marked *Not started*, *Best 2 / 3* or *Passed*
- **Sound drills**: The Ear Witness (redacted transcript) and The Decoder (reduced forms such as *gonna* and *shoulda*)

## What teachers get

- **Progress**: a gradebook of every student against every published lesson, filterable by class and downloadable as CSV
- **Lessons**: create and edit lessons in the browser by uploading an MP3, writing questions, choosing the correct answers and a pass mark, adding the transcript, and timing each language note with "Use current time". Lessons stay as drafts until you publish them.
- **Classes**: create classes, copy their join codes, or issue a new code
- **Teacher guide**: the research behind the lessons: how listening works, classroom methods, a material finder, six full articles and an APA reference list

## Setting it up

### 1. Supabase: link the site and choose how emails work

The database, security rules and audio storage are already set up in the Supabase project. Two settings in the Supabase dashboard remain:

**a. Tell Supabase where the site lives.** Go to **Authentication → URL Configuration**:
- **Site URL**: your GitHub Pages address, for example `https://your-username.github.io/listening-lab/`
- **Redirect URLs**: add the same address

**b. Make sure students can receive emails.** Supabase's built-in email sender only delivers to members of your Supabase team, and only a few emails an hour, so students won't receive confirmation or password-reset emails. Choose one:

- **Recommended:** connect an email service under **Authentication → Emails → SMTP Settings**. [Resend](https://resend.com/docs/send-with-supabase-smtp) and [Brevo](https://help.brevo.com/hc/en-us/articles/7924908994450-Send-transactional-emails-using-Brevo-SMTP) both have free plans. Then raise the email limit under **Authentication → Rate Limits**.
- **Quicker:** turn off **Confirm email** under **Authentication → Sign In / Providers → Email**. Students can sign in straight after signing up, and the class code still keeps outsiders out. Password-reset emails still need an email service, though, so you would reset forgotten passwords from the **Authentication → Users** page.

### 2. Publish on GitHub Pages

1. Create a new repository on GitHub and upload all the files, keeping the `css`, `js` and `supabase` folders.
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to *Deploy from a branch*, choose `main` and `/ (root)`, then click **Save**.
4. After a minute or two the site is live at `https://<your-username>.github.io/<repository-name>/`.

### 3. Create your teacher account

Open the site, choose **Create account**, and enter your **teacher code** in the class code field. Your account becomes a teacher account. Keep the code private: anyone who has it can create a teacher account.

### 4. Finish the first lesson

The Sheldon lesson is already in the database as a draft, with its questions, transcript and notes. In **Lessons**, open it, upload the MP3, check the note timings, tick **Published** and save.

### 5. Add your classes

A class called *Prep A* already exists. In **Classes**, rename or delete it, create your own, and give each class its join code.

## How the data is protected

- Every table uses Supabase row level security. Students can read only their own profile and scores, and only published lessons.
- Answer keys are visible only to teachers. Quizzes are graded by a database function.
- Transcripts and language notes unlock only after a student passes that lesson.
- Lesson audio sits in a private storage bucket. Only signed-in members can play it, through links that expire after three hours.
- Students can't change their own role or create their own attempts.
- The key in `js/config.js` is Supabase's public key and is meant to be published. It gives no access beyond what the security rules allow.
- The Teacher guide is hidden from students in the menus, but its text is part of the page's code, so anyone determined can read it. It contains only published research, nothing private.

`supabase/schema.sql` holds the full database setup, so you can recreate it in a new Supabase project if needed.

## Customising

- **Colours and fonts**: the variables at the top of `css/style.css` (`--blue`, `--coral`, `--hl` and others). Light and dark themes both come from the same variables.
- **Material finder suggestions**: the `recFor()` function in `js/app.js`.
- **References**: the `REFS` list near the end of `js/app.js`.
- **Changing the teacher code**: in the Supabase SQL editor, run `update public.app_settings set value = 'NEW-CODE' where key = 'teacher_code';`

## Main sources

Built on the work of David Nunan, Jack C. Richards, Michael Rost, Larry Vandergrift and Christine Goh. The full APA reference list is in the Teacher guide.

## Licence

No licence has been chosen yet. To let others reuse the material, add a `LICENSE` file. [Creative Commons BY 4.0](https://creativecommons.org/licenses/by/4.0/) is a common choice for teaching resources.
