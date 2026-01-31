require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { google } = require('googleapis');
const stream = require('stream');
const path = require('path');
const fs = require('fs');
const app = express();

// Increase limit for Base64 uploads
app.use(express.json({ limit: '50mb' }));
app.use(cors());

// Serve uploads folder (fallback)
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir);

// --- CONFIGURATION ---
const SPREADSHEET_ID = process.env.SPREADSHEET_ID; 
const SUBJECTIVE_FOLDER_ID = process.env.SUBJECTIVE_FOLDER_ID; 
// const CREDENTIALS_FILE = process.env.CREDENTIALS_FILE;
// const CREDENTIALS_PATH = path.join(__dirname, CREDENTIALS_FILE);

// // Check if credentials exist
// if (!fs.existsSync(CREDENTIALS_PATH)) {
//   console.error("❌ ERROR: credentials.json not found in server folder.");
// }

const auth = new google.auth.GoogleAuth({
  credentials: {
    client_email: process.env.GOOGLE_CLIENT_EMAIL,
    private_key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'),  // Handle newlines properly
  },
  scopes: ['https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/drive'],
});

const sheets = google.sheets({ version: 'v4', auth });
const drive = google.drive({ version: 'v3', auth });

// --- HELPERS ---

async function fetchSheetSafe(range) {
  try {
    const res = await sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range });
    return res.data.values || [];
  } catch (e) {
    console.error(`Sheet '${range}' error: ${e.message}`);
    return [];
  }
}

function getIdx(headers, name) {
  if (!headers || !Array.isArray(headers)) return -1;
  return headers.findIndex(h => String(h).trim().toLowerCase() === String(name).trim().toLowerCase());
}

function parseDateTime(val) {
  if (!val) return null;
  if (typeof val === 'number') {
    return new Date(Math.round((val - 25569) * 86400 * 1000));
  }
  const str = String(val);
  const parts = str.split(' ');
  if (parts.length < 2) return null;
  const d = parts[0].split('/');
  const t = parts[1].split(':');
  if (d.length < 3) return null;
  return new Date(d[2], d[1] - 1, d[0], t[0], t[1], t[2] || 0);
}

function normalizeDriveUrl(url) {
  if (!url) return '';
  url = url.toString().trim();
  if (url.startsWith('https://drive.google.com') || url.startsWith('https://lh3.googleusercontent.com')) return url;

  let id = '';
  const m = url.match(/\/d\/([^\/\?]+)/);
  if (m) id = m[1];
  else {
    const m2 = url.match(/[?&]id=([^&]+)/);
    if (m2) id = m2[1];
  }

  if (id) return `https://drive.google.com/thumbnail?id=${id}&sz=w1000`;
  return url;
}

function isBatchAllowed(studentBatch, testBatch) {
  if (!studentBatch || !testBatch) return false;
  const sBatches = studentBatch.toString().split(',').map(s => s.trim().toLowerCase());
  const tBatches = testBatch.toString().split(',').map(s => s.trim().toLowerCase());
  return sBatches.some(sb => tBatches.includes(sb));
}

// --- ROUTES ---

// 1. LOGIN
app.post('/api/login', async (req, res) => {
  try {
    const { mobile, password } = req.body;
    const rows = await fetchSheetSafe('Student_List');
    if (rows.length < 2) return res.status(401).json({ message: "No students found." });

    const h = rows[0];
    const idxMob = getIdx(h, 'Student No.');
    const idxPass = getIdx(h, 'Password');

    const studentRow = rows.find(r =>
      String(r[idxMob]).trim() === String(mobile).trim() &&
      String(r[idxPass]).trim() === String(password).trim()
    );

    if (!studentRow) return res.status(401).json({ message: "Invalid mobile or password." });

    res.json({
      studentNo: studentRow[idxMob],
      name: studentRow[getIdx(h, 'Student Name')],
      batch: studentRow[getIdx(h, 'Batch Name')],
      email: studentRow[getIdx(h, "Gmail I'D")],
      rollNo: studentRow[getIdx(h, 'Roll No.')],
      regNo: studentRow[getIdx(h, 'MCC App Reg. No.')]
    });

  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Login Error" });
  }
});

// 2. DASHBOARD
app.post('/api/dashboard', async (req, res) => {
  try {
    const { studentNo } = req.body;

    const [stuRows, paperRows, omrDataRows, subjDataRows, omrSheetRows] = await Promise.all([
      fetchSheetSafe('Student_List'),
      fetchSheetSafe('Paper_data'),
      fetchSheetSafe('OMR DATA'),
      fetchSheetSafe('Subjective_data'),
      fetchSheetSafe('OMR')
    ]);

    if (stuRows.length < 2) return res.status(500).json({ message: "Student_List empty" });
    const stuH = stuRows[0];
    const stu = stuRows.find(r => String(r[getIdx(stuH, 'Student No.')]).trim() === String(studentNo).trim());
    if (!stu) return res.status(404).json({ message: "Student not found." });

    const student = {
      email: String(stu[getIdx(stuH, "Gmail I'D")]).trim().toLowerCase(),
      batch: String(stu[getIdx(stuH, 'Batch Name')]).trim()
    };

    const nowMs = Date.now();

    // Attempts
    const omrAttempts = {};
    if (omrDataRows.length > 1) {
      const h = omrDataRows[0];
      const iE = getIdx(h, "Gmail I'D");
      const iP = getIdx(h, 'Paper ID');
      omrDataRows.slice(1).forEach(r => {
        if (String(r[iE]).trim().toLowerCase() === student.email) {
          omrAttempts[String(r[iP]).trim()] = true;
        }
      });
    }

    const subjAttempts = {};
    if (subjDataRows.length > 1) {
      const h = subjDataRows[0];
      const iE = getIdx(h, "Gmail I'D");
      const iP = getIdx(h, 'Paper ID');
      subjDataRows.slice(1).forEach(r => {
        if (String(r[iE]).trim().toLowerCase() === student.email) {
          subjAttempts[String(r[iP]).trim()] = true;
        }
      });
    }

    // Exams
    const omrExams = [];
    const subjectiveExams = [];

    if (paperRows.length > 1) {
      const h = paperRows[0];
      const m = {
        pid: getIdx(h, 'Paper ID'),
        type: getIdx(h, 'Paper Type'),
        dt: getIdx(h, 'Exam DateTime'),
        dur: getIdx(h, 'Exam Duration'),
        course: getIdx(h, 'Course'),
        sub: getIdx(h, 'Subject'),
        topic: getIdx(h, 'Topic'),
        batch: getIdx(h, 'Batches'),
        pdf: getIdx(h, 'CSV/PDF')
      };

      paperRows.slice(1).forEach(r => {
        if (!isBatchAllowed(student.batch, r[m.batch])) return;
        const dt = parseDateTime(r[m.dt]);
        if (!dt) return;

        const exam = {
          paperId: r[m.pid],
          paperType: r[m.type],
          examDateTimeMs: dt.getTime(),
          examDateTimeStr: r[m.dt],
          durationMinutes: Number(r[m.dur]),
          course: r[m.course],
          subject: r[m.sub],
          topic: r[m.topic]
        };

        if (String(exam.paperType).trim() === 'OMR') {
          exam.attempted = !!omrAttempts[exam.paperId];
          omrExams.push(exam);
        } else if (String(exam.paperType).trim() === 'Subjective') {
          exam.attempted = !!subjAttempts[exam.paperId];
          exam.pdfUrl = r[m.pdf];
          subjectiveExams.push(exam);
        }
      });
    }

    // Results (your existing logic)
    const omrResults = [];
    const qMetaMap = {};
    if (omrSheetRows.length > 1) {
      const qh = omrSheetRows[0];
      const qiPID = getIdx(qh, 'Paper ID');
      const qiQID = getIdx(qh, 'Question ID');
      const qiQ = getIdx(qh, 'Question');
      const qiImg = getIdx(qh, 'Image');
      const qiA = getIdx(qh, 'OptionA');
      const qiB = getIdx(qh, 'OptionB');
      const qiC = getIdx(qh, 'OptionC');
      const qiD = getIdx(qh, 'OptionD');
      const qiCor = getIdx(qh, 'Correct');

      omrSheetRows.slice(1).forEach(r => {
        const key = `${String(r[qiPID]).trim()}_${String(r[qiQID]).trim()}`;
        qMetaMap[key] = {
          q: r[qiQ],
          img: normalizeDriveUrl(r[qiImg]),
          a: r[qiA], b: r[qiB], c: r[qiC], d: r[qiD],
          correct: String(r[qiCor]).trim().toUpperCase()
        };
      });
    }

    if (omrDataRows.length > 1) {
      const h = omrDataRows[0];
      const iE = getIdx(h, "Gmail I'D");
      const iP = getIdx(h, 'Paper ID');
      const iPub = getIdx(h, 'Result Publish Time');
      const iQID = getIdx(h, 'Question ID');
      const iAns = getIdx(h, 'Answer Given');
      const iMarks = getIdx(h, 'Marks');
      const iDT = getIdx(h, 'Exam DateTime');

      const grouped = {};
      omrDataRows.slice(1).forEach(r => {
        if (String(r[iE]).trim().toLowerCase() !== student.email) return;
        const pid = String(r[iP]).trim();
        if (!pid) return;

        let isPublished = false;
        let publishTimeStr = "";
        const pubVal = r[iPub];
        if (pubVal) {
          const pd = parseDateTime(pubVal);
          if (pd) {
            isPublished = (pd.getTime() <= nowMs);
            publishTimeStr = pubVal;
          } else publishTimeStr = String(pubVal);
        }

        if (!grouped[pid]) {
          const pRow = paperRows.find(pr => String(pr[getIdx(paperRows[0], 'Paper ID')]).trim() === pid);
          const subj = pRow ? pRow[getIdx(paperRows[0], 'Subject')] : '';
          grouped[pid] = {
            paperId: pid,
            examDateTimeStr: r[iDT],
            subject: subj,
            totalMarks: 0,
            details: [],
            isPublished: isPublished,
            publishTimeStr: publishTimeStr
          };
        }

        const marks = Number(r[iMarks]) || 0;
        grouped[pid].totalMarks += marks;

        const qid = String(r[iQID]).trim();
        const meta = qMetaMap[`${pid}_${qid}`] || {};

        grouped[pid].details.push({
          questionId: qid,
          question: meta.q || '',
          imageUrl: meta.img || '',
          optionA: meta.a, optionB: meta.b, optionC: meta.c, optionD: meta.d,
          correct: meta.correct,
          answerGiven: String(r[iAns]).trim().toUpperCase(),
          marks: marks
        });
      });

      for (const k in grouped) omrResults.push(grouped[k]);
    }

    const subjectiveResults = [];
    if (subjDataRows.length > 1) {
      const h = subjDataRows[0];
      const iE = getIdx(h, "Gmail I'D");
      const iP = getIdx(h, 'Paper ID');
      const iDT = getIdx(h, 'Exam DateTime');
      const iBatch = getIdx(h, 'Batch');
      const iUpload = getIdx(h, 'Uploaded PDF');
      const iQPdf = getIdx(h, 'Question pdf');
      const iCPdf = getIdx(h, 'Checked pdf');
      const iMarks = getIdx(h, 'Marks');
      const iRem = getIdx(h, 'Remarks');
      const iAnsKey = getIdx(h, 'Answer Key');
      const iResPub = getIdx(h, 'Result Publish Time');
      const iSubj = getIdx(h, 'Subject');
      const iTopic = getIdx(h, 'Topic');
      let iResult = getIdx(h, 'Result'); 
      if (iResult === -1) iResult = 12; 

      subjDataRows.slice(1).forEach(r => {
        if (String(r[iE]).trim().toLowerCase() !== student.email) return;

        let isKeyPub = false;
        const pubVal = r[iResPub];
        if (pubVal) {
          const pd = parseDateTime(pubVal);
          if (pd && pd.getTime() <= nowMs) isKeyPub = true;
        }

        subjectiveResults.push({
          paperId: r[iP],
          examDateTimeStr: r[iDT],
          batch: r[iBatch],
          uploadedPdf: r[iUpload],
          questionPdf: r[iQPdf],
          checkedPdf: r[iCPdf],
          marks: r[iMarks],
          remarks: r[iRem],
          answerKeyUrl: r[iAnsKey],
          isAnswerKeyPublished: isKeyPub,
          subject: r[iSubj],
          topic: r[iTopic],
          examResult: r[iResult]
        });
      });
    }

    res.json({
      omrExams,
      subjectiveExams,
      results: { omrResults, subjectiveResults }
    });

  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Dashboard Fetch Error" });
  }
});

// 3. GET OMR EXAM
app.post('/api/get-omr-exam', async (req, res) => {
  try {
    const { paperId } = req.body;
    const paperRows = await fetchSheetSafe('Paper_data');
    if (paperRows.length < 2) return res.status(404).send("Paper_data empty");

    const ph = paperRows[0];
    const paper = paperRows.find(r => String(r[getIdx(ph, 'Paper ID')]).trim() === String(paperId).trim());
    if (!paper) return res.status(404).send("Paper not found");

    const duration = Number(paper[getIdx(ph, 'Exam Duration')]);
    const dt = parseDateTime(paper[getIdx(ph, 'Exam DateTime')]);
    const endTimeMs = dt.getTime() + duration * 60000;

    const omrRows = await fetchSheetSafe('OMR');
    if (omrRows.length < 2) return res.json({ paperId, durationMinutes: duration, endTimeMs, questions: [] });

    const oh = omrRows[0];
    const m = {
      pid: getIdx(oh, 'Paper ID'),
      qid: getIdx(oh, 'Question ID'),
      q: getIdx(oh, 'Question'),
      img: getIdx(oh, 'Image'),
      a: getIdx(oh, 'OptionA'),
      b: getIdx(oh, 'OptionB'),
      c: getIdx(oh, 'OptionC'),
      d: getIdx(oh, 'OptionD'),
    };

    const questions = [];
    omrRows.slice(1).forEach(r => {
      if (String(r[m.pid]).trim() === String(paperId).trim()) {
        questions.push({
          questionId: r[m.qid],
          question: r[m.q],
          imageUrl: normalizeDriveUrl(r[m.img]),
          optionA: r[m.a], optionB: r[m.b], optionC: r[m.c], optionD: r[m.d]
        });
      }
    });

    res.json({ paperId, durationMinutes: duration, endTimeMs, questions });

  } catch (e) {
    console.error(e);
    res.status(500).send(e.message);
  }
});

// 4. SUBMIT OMR
app.post('/api/submit-omr', async (req, res) => {
  try {
    const { student, paperId, responses } = req.body;
    const nowStr = new Date().toLocaleString('en-GB'); 

    const values = responses.map(r => [
      student.rollNo, student.regNo, student.email, paperId, nowStr, student.batch, r.questionId, r.answerGiven
    ]);

    await sheets.spreadsheets.values.append({
      spreadsheetId: SPREADSHEET_ID,
      range: 'OMR DATA',
      valueInputOption: 'USER_ENTERED',
      requestBody: { values }
    });

    res.json({ status: 'ok' });
  } catch (e) {
    res.status(500).send(e.message);
  }
});

// 5. UPLOAD PDF (BASE64 -> DRIVE -> SHEET) - REFERENCE LOGIC RESTORED
app.post('/api/upload-pdf', async (req, res) => {
  try {
    const { student, paperId, dataUrl, fileName, examDateTime } = req.body;

    if (!dataUrl) return res.status(400).send("No file data.");

    // Convert Base64 to Stream
    const buffer = Buffer.from(dataUrl.split(',')[1], 'base64');
    const bufferStream = new stream.PassThrough();
    bufferStream.end(buffer);

    // Upload to Shared Drive
    // Using supportsAllDrives: true as required
    const driveRes = await drive.files.create({
      requestBody: {
        name: fileName || `${paperId}_${student.studentNo}.pdf`,
        parents: [SUBJECTIVE_FOLDER_ID]
      },
      media: {
        mimeType: 'application/pdf',
        body: bufferStream
      },
      fields: 'id, webViewLink',
      supportsAllDrives: true,
      supportsTeamDrives: true
    });

    const fileUrl = driveRes.data.webViewLink;

    // Append to Sheet
    const row = [student.rollNo, student.regNo, student.email, paperId, examDateTime, student.batch, fileUrl];
    await sheets.spreadsheets.values.append({ spreadsheetId: SPREADSHEET_ID, range: 'Subjective_data', valueInputOption: 'USER_ENTERED', requestBody: { values: [row] } });
    
    res.json({ status: 'ok', url: fileUrl });

  } catch (e) { 
    console.error("Drive Upload Error:", e);
    res.status(500).send("Upload failed: " + (e.message || e)); 
  }
});

// 6. CHANGE PASSWORD
app.post('/api/change-password', async (req, res) => {
  try {
    const { studentNo, oldPassword, newPassword } = req.body;
    const rows = await fetchSheetSafe('Student_List');
    if(rows.length < 2) return res.status(500).json({ message: "No students found." });

    const h = rows[0];
    const idxNo = getIdx(h, 'Student No.');
    const idxPass = getIdx(h, 'Password');

    const rowIndex = rows.findIndex(r => String(r[idxNo]).trim() === String(studentNo).trim());
    if(rowIndex === -1) return res.status(404).json({ message: "Student not found." });

    const currentPass = String(rows[rowIndex][idxPass] || '').trim();
    if(currentPass !== String(oldPassword).trim()) {
      return res.status(401).json({ message: "Wrong current password." });
    }

    const sheetRowNumber = rowIndex + 1; // 1-based
    const colNumber = idxPass + 1; // 1-based

    await sheets.spreadsheets.values.update({
      spreadsheetId: SPREADSHEET_ID,
      range: `Student_List!${String.fromCharCode(64 + colNumber)}${sheetRowNumber}`,
      valueInputOption: 'RAW',
      requestBody: { values: [[newPassword]] }
    });

    res.json({ status: 'ok' });

  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Password change failed." });
  }
});

// =====================================================
// === DEPLOYMENT CONFIGURATION (VERCEL) ===
// =====================================================

// 1. Serve Static Files from React Build
app.use(express.static(path.join(__dirname, 'build')));

// 2. Handle Catch-All Routing (FIXED: Uses Regex to avoid Vercel 500 Error)
app.get(/.*/, (req, res) => {
  res.sendFile(path.join(__dirname, 'build', 'index.html'));
});

// =====================================================
// === SERVER STARTUP ===
// =====================================================

const PORT = process.env.PORT || 8800;

// Only start the server if running locally
// Vercel imports the app as a module, so it skips this block
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
}

// Export app for Vercel
module.exports = app;