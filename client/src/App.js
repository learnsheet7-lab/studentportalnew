  import React, { useState, useEffect, useCallback , useRef} from 'react';
  import axios from 'axios';
  import './App.css';

  const API_URL = process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3000';


  function App() {
    const [view, setView] = useState('login'); 
    const [student, setStudent] = useState(null);
    
    const [mobile, setMobile] = useState('');
    const [password, setPassword] = useState('');
    const [showPass, setShowPass] = useState(false);
    const [loginStatus, setLoginStatus] = useState('');

    const [activeTab, setActiveTab] = useState('objective');
    const [loading, setLoading] = useState(false);
    const [omrExams, setOmrExams] = useState([]);
    const [subjExams, setSubjExams] = useState([]);
    const [results, setResults] = useState({ omrResults: [], subjectiveResults: [] });
    const [currentTime, setCurrentTime] = useState(Date.now());

    const [currentExam, setCurrentExam] = useState(null);
    const [answers, setAnswers] = useState({});
    const [examTimeLeft, setExamTimeLeft] = useState(null);
    const [examLoading, setExamLoading] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    
    const [uploadingPaperId, setUploadingPaperId] = useState(null);

    const [notification, setNotification] = useState(null); 
    const [showResultModal, setShowResultModal] = useState(false);
    const [resultModalData, setResultModalData] = useState(null);
    const [showPassModal, setShowPassModal] = useState(false);
    const [showStartConfirm, setShowStartConfirm] = useState(false);
    const [selectedPaperId, setSelectedPaperId] = useState(null);
    const [passForm, setPassForm] = useState({ old: '', new: '', confirm: '' });
    const [showOld, setShowOld] = useState(false);
    const [showNew, setShowNew] = useState(false);
    const [showConfirm, setShowConfirm] = useState(false);

    // ✅ Stable (never-unmount) file input for Subjective PDF upload
    const globalPdfInputRef = useRef(null);
    const [pendingUploadExam, setPendingUploadExam] = useState(null);

    const showToast = useCallback((message, type = 'success') => {
      setNotification({ message, type });
    }, []);

    const loadDashboard = useCallback(async (studentNo) => {
      setLoading(true);
      try {
        const res = await axios.post(`${API_URL}/dashboard`, { studentNo });
        setOmrExams(res.data.omrExams || []);
        setSubjExams(res.data.subjectiveExams || []);
        setResults(res.data.results || { omrResults: [], subjectiveResults: [] });
      } catch (e) { 
        console.error(e);
        showToast("Failed to load dashboard: " + (e.response?.data?.message || e.message), "error");
      } 
      finally { setLoading(false); }
    }, [showToast]);

    const submitExam = useCallback(async (auto = false) => {
      if (!currentExam) return;
      if (!auto && Object.keys(answers).length === 0) { showToast("Attempt at least one question.", "error"); return; }
      setSubmitting(true);
      try {
        const responseArr = Object.keys(answers).map(qid => ({ questionId: qid, answerGiven: answers[qid] }));
        await axios.post(`${API_URL}/submit-omr`, { student, paperId: currentExam.paperId, responses: responseArr });
        showToast("Submitted successfully!");
        localStorage.removeItem(`ans_${student.studentNo}_${currentExam.paperId}`);
        setCurrentExam(null);
        setView('dashboard');
        loadDashboard(student.studentNo);
      } catch (e) { showToast("Submission error", "error"); }
      finally { setSubmitting(false); }
    }, [currentExam, answers, student, loadDashboard, showToast]);

    useEffect(() => {
      const saved = localStorage.getItem('portal_session');
      if (saved) {
        try {
          const sess = JSON.parse(saved);
          if (sess && sess.expiry > Date.now()) {
            setStudent(sess.student);
            setView('dashboard');
            loadDashboard(sess.student.studentNo);
          } else { localStorage.removeItem('portal_session'); }
        } catch (e) { localStorage.removeItem('portal_session'); }
      }
      const timer = setInterval(() => setCurrentTime(Date.now()), 1000);
      return () => clearInterval(timer);
    }, [loadDashboard]);

    useEffect(() => {
      if (!currentExam || !examTimeLeft) return;
      const interval = setInterval(() => {
        const diff = currentExam.endTimeMs - Date.now();
        if (diff <= 0) { clearInterval(interval); submitExam(true); }
        else setExamTimeLeft(diff);
      }, 1000);
      return () => clearInterval(interval);
    }, [currentExam, examTimeLeft, submitExam]);

    useEffect(() => {
      if (!notification) return;
      const t = setTimeout(() => setNotification(null), 3000);
      return () => clearTimeout(t);
    }, [notification]);

    // --- AUTH ---
    const handleLogin = async () => {
      if(!mobile || !password) { setLoginStatus('Enter credentials'); return; }
      setLoginStatus('Authenticating...');
      try {
        const res = await axios.post(`${API_URL}/login`, { mobile, password });
        const stu = res.data;
        setStudent(stu);
        localStorage.setItem('portal_session', JSON.stringify({ student: stu, expiry: Date.now() + 43200000 }));
        setView('dashboard');
        loadDashboard(stu.studentNo);
      } catch (e) {
        setLoginStatus(e.response?.data?.message || 'Login failed');
      }
    };

    const handleLogout = () => {
      localStorage.removeItem('portal_session');
      setStudent(null);
      setView('login');
      setMobile(''); setPassword('');
    };

    const handleChangePassword = async () => {
      if (!passForm.old || !passForm.new || !passForm.confirm) { showToast("Fill all fields", "error"); return; }
      if (passForm.new !== passForm.confirm) { showToast("New passwords do not match", "error"); return; }
      try {
        await axios.post(`${API_URL}/change-password`, {
          studentNo: student.studentNo,
          oldPassword: passForm.old,
          newPassword: passForm.new
        });
        showToast("Password changed! Please login again.");
        setTimeout(() => {
          handleLogout();
          setShowPassModal(false);
        }, 1500);
      } catch (e) {
        showToast(e.response?.data?.message || "Failed", "error");
      }
    };

    // --- OMR Exam ---
    const triggerStartExam = (paperId) => {
      setSelectedPaperId(paperId);
      setShowStartConfirm(true);
    };

    const proceedStartExam = async () => {
      setShowStartConfirm(false);
      setExamLoading(true);
      try {
        const res = await axios.post(`${API_URL}/get-omr-exam`, {
          paperId: selectedPaperId,
          studentNo: student.studentNo
        });
        const examData = res.data;
        setCurrentExam(examData);

        const savedKey = `ans_${student.studentNo}_${selectedPaperId}`;
        const savedAns = localStorage.getItem(savedKey);
        setAnswers(savedAns ? JSON.parse(savedAns) : {});

        setExamTimeLeft(examData.endTimeMs - Date.now());
        setView('exam');
      } catch (e) {
        showToast("Error starting exam: " + (e.response?.data?.message || e.message), "error");
      } finally {
        setExamLoading(false);
      }
    };

    const handleAnswerSelect = (qid, opt) => {
      const newAns = { ...answers };
      if (newAns[qid] === opt) delete newAns[qid];
      else newAns[qid] = opt;

      setAnswers(newAns);

      if (student && currentExam) {
        localStorage.setItem(`ans_${student.studentNo}_${currentExam.paperId}`, JSON.stringify(newAns));
      }
    };

    // ✅ Open file picker using ONE global hidden input (prevents onChange loss due to re-renders)
    const openSubjectiveUploadPicker = (exam) => {
      setPendingUploadExam(exam);
      setTimeout(() => {
        if (globalPdfInputRef.current) globalPdfInputRef.current.click();
      }, 0);
    };

    const onGlobalPdfSelected = async (e) => {
      const inputElement = e.target;
      const file = inputElement.files && inputElement.files[0];
      const exam = pendingUploadExam;

      const resetInput = () => { try { inputElement.value = null; } catch (_) {} };

      if (!file || !exam) { resetInput(); return; }

      if (file.size > 50 * 1024 * 1024) { 
        showToast("File too large (Max 50MB)", "error"); 
        resetInput();
        setPendingUploadExam(null);
        return; 
      }

      if(!window.confirm(`Upload ${file.name}?`)) { 
        resetInput();
        setPendingUploadExam(null);
        return; 
      }

      setUploadingPaperId(exam.paperId);
      showToast("Uploading PDF...", "info");

      const reader = new FileReader();
      reader.onerror = () => {
        showToast("Failed to read PDF.", "error");
        setUploadingPaperId(null);
        resetInput();
        setPendingUploadExam(null);
      };
      reader.onload = async () => {
        try {
          await axios.post(`${API_URL}/upload-pdf`, { 
            student, 
            paperId: exam.paperId, 
            dataUrl: reader.result,
            fileName: `${exam.paperId}_${student.studentNo}.pdf`, 
            examDateTime: exam.examDateTimeStr
          });
          showToast("Uploaded successfully!");
          loadDashboard(student.studentNo);
        } catch (err) { 
          console.error("Upload failed", err);
          showToast("Upload failed: " + (err.response?.data?.message || err.message), "error");
        } finally {
          setUploadingPaperId(null);
          resetInput();
          setPendingUploadExam(null);
        }
      };
      reader.readAsDataURL(file);
    };

    // kept for compatibility (but now uses the stable picker)
    const handlePdfUpload = async (_e, exam) => {
      openSubjectiveUploadPicker(exam);
    };

    // --- HELPERS ---
    const formatTime = (ms) => {
      if (ms <= 0) return "00:00:00";
      const h = Math.floor(ms / 3600000);
      const m = Math.floor((ms % 3600000) / 60000);
      const s = Math.floor((ms % 60000) / 1000);
      return `${h > 0 ? h + ':' : ''}${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
    };

    const getExamStatus = (exam) => {
      if (exam.attempted) return { type: 'Completed', label: 'Attempted' };

      const start = exam.examDateTimeMs;
      const end = start + (exam.durationMinutes * 60000);

      if (currentTime < start) return { type: 'Upcoming', label: 'Upcoming' };
      if (currentTime > end) return { type: 'Completed', label: 'Not Attempted' };
      return { type: 'Live', label: 'Live' };
    };

    const groupExams = (exams) => {
      const grouped = { Live: [], Upcoming: [], Completed: [] };
      exams.forEach(ex => {
        const status = getExamStatus(ex);
        grouped[status.type].push({ ...ex, statusLabel: status.label });
      });
      const descSort = (a, b) => b.examDateTimeMs - a.examDateTimeMs;
      grouped.Live.sort(descSort);
      grouped.Upcoming.sort(descSort);
      grouped.Completed.sort(descSort);
      return grouped;
    };

    const openResult = (r) => {
      let correct = 0, wrong = 0, unans = 0;
      r.details.forEach(q => {
        if (!q.answerGiven) unans++;
        else if (q.answerGiven === q.correct) correct++;
        else wrong++;
      });
      setResultModalData({ ...r, correct, wrong, unans });
      setShowResultModal(true);
    };

    const ExamTable = ({ exams, type, isSubjective }) => {
      if (exams.length === 0) return null;

      return (
        <div className="exam-group">
          <h3 className={`group-header ${type.toLowerCase()}`}>{type} Tests ({exams.length})</h3>
          <div className="table-wrapper">
            <table>
              <thead>
                <tr>
                  <th style={{width:'30%'}}>Date & Time / Course</th>
                  <th style={{width:'15%'}}>Duration</th>
                  <th style={{width:'30%'}}>Subject / Topic</th>
                  <th style={{width:'25%'}}>Status / Action</th>
                </tr>
              </thead>
              <tbody>
                {exams.map(ex => {
                  const endMs = ex.examDateTimeMs + (ex.durationMinutes * 60000);
                  const isLive = type === 'Live';
                  const isUploading = uploadingPaperId === ex.paperId;

                  return (
                    <tr key={ex.paperId}>
                      <td><div className="exam-time">{ex.examDateTimeStr}</div><div className="text-secondary">{ex.course}</div></td>
                      <td>{ex.durationMinutes} min</td>
                      <td><div className="subject-cell">{ex.subject}</div><div className="topic-cell">{ex.topic}</div></td>
                      <td>
                        {!isSubjective && (
                          isLive ? 
                          <div className="live-cell"><span className="live-badge">● LIVE</span><div className="timer-text">Ends: {formatTime(endMs - currentTime)}</div><button className="start-btn" onClick={()=>triggerStartExam(ex.paperId)}>Start</button></div> :
                          type === 'Upcoming' ? <div className="upcoming-cell"><div className="timer-text" style={{color:'#4f46e5'}}>Starts: {formatTime(ex.examDateTimeMs - currentTime)}</div></div> :
                          <button className="start-btn grey-btn" disabled>{ex.statusLabel === 'Attempted' ? 'Attempted' : 'Not Attempted'}</button>
                        )}
                        
                        {isSubjective && (
                          <div className="action-buttons">
                            {type !== 'Upcoming' && ex.pdfUrl && <button className="download-btn" onClick={()=>window.open(ex.pdfUrl,'_blank')}>Question Paper</button>}
                            
                            {ex.attempted ? <button className="start-btn grey-btn" disabled>Attempted</button> : (
                              isLive ? 
                              <div className="live-cell"><span className="live-badge">● LIVE</span><div className="timer-text">Ends: {formatTime(endMs - currentTime)}</div>
                              
                              {/* Upload Answer */}
                              <button
                                className={`start-btn ${isUploading ? 'grey-btn' : ''}`}
                                disabled={isUploading}
                                onClick={() => { if (!isUploading) openSubjectiveUploadPicker(ex); }}
                              >
                                {isUploading ? 'Uploading...' : 'Upload'}
                              </button>
                              </div> :
                              type === 'Upcoming' ? 
                              <div className="upcoming-cell"><div className="timer-text" style={{color:'#4f46e5'}}>Starts: {formatTime(ex.examDateTimeMs - currentTime)}</div></div> :
                              <button className="start-btn grey-btn" disabled>Not Attempted</button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      );
    };

    // --- RENDER ---
    if (view === 'login') {
      return (
        <div className="page">
          <div className="card login-card">
            <div className="login-header"><h2>Student Login</h2></div>
            <div className="login-body">
              <div className="login-row">
                <label>Student No.</label>
                <input type="text" value={mobile} onChange={e=>setMobile(e.target.value)} />
              </div>
              <div className="login-row">
                <label>Password</label>
                <div className="password-wrapper">
                  <input type={showPass ? "text" : "password"} value={password} onChange={e=>setPassword(e.target.value)} />
                  <i className={`fa-regular ${showPass ? "fa-eye-slash" : "fa-eye"} password-toggle`} onClick={()=>setShowPass(!showPass)}></i>
                </div>
              </div>
              <button className="start-btn w-100" onClick={handleLogin}>Login</button>
              <div className="login-status">{loginStatus}</div>
            </div>
          </div>

          {notification && (
            <div className={`notification ${notification.type}`}>
              <i className={`fa-solid ${
                notification.type==='success' ? 'fa-check-circle' :
                notification.type==='info' ? 'fa-circle-info' : 'fa-circle-exclamation'
              }`}></i>
              {notification.message}
            </div>
          )}
        </div>
      );
    }

    if (view === 'exam') {
      return (
        <div className="page">
          <div className="exam-header-bar">
            <div className="exam-title-section"><h1>Live Objective Test</h1></div>
            <div className="timer-box"><i className="fa-regular fa-clock"></i><span>{formatTime(examTimeLeft)}</span></div>
          </div>

          <div className="exam-container">
            {currentExam && currentExam.questions.map((q, i) => (
              <div key={q.questionId} className="omr-question">
                <div className="question-header">
                  <span className="q-number">Q{i+1}</span>
                  <div className="question-text">{q.question}</div>
                </div>

                {q.imageUrl && (
                  <div className="q-image-box">
                    <img src={q.imageUrl} alt="img" className="q-img" referrerPolicy="no-referrer" />
                  </div>
                )}

                <div className="options">
                  {['A','B','C','D'].map(opt => (
                    <div
                      key={opt}
                      className={`option-item ${answers[q.questionId]===opt ? 'selected' : ''}`}
                      onClick={()=>handleAnswerSelect(q.questionId, opt)}
                    >
                      <span className="opt-letter">{opt}</span>
                      <span className="opt-text">{q[`option${opt}`]}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}

            <button
              className={`start-btn submit-btn ${submitting ? 'grey-btn' : ''}`}
              disabled={submitting}
              onClick={()=>submitExam(false)}
            >
              {submitting ? 'Submitting...' : 'Submit Test'}
            </button>
          </div>
        </div>
      );
    }

    const groupedOmr = groupExams(omrExams);
    const groupedSubj = groupExams(subjExams);

    return (
      <div className="page">
        {/* ✅ Global hidden input to capture PDF selection reliably */}
        <input
          ref={globalPdfInputRef}
          type="file"
          accept="application/pdf"
          style={{ display: 'none' }}
          onChange={onGlobalPdfSelected}
        />

        <header className="header"><h1>Student Portal</h1></header>

        <div className="top-bar">
          <div className="welcome-section">
            <h2>Welcome, {student?.name}</h2>
            <p>{student?.batch}</p>
          </div>
          <div className="top-bar-right">
            <button className="secondary-btn" onClick={()=>setShowPassModal(true)}>Change Password</button>
            <button className="logout-btn" onClick={handleLogout}>Logout</button>
          </div>
        </div>

        <div className="tab-strip">
          <button className={`tab-btn ${activeTab==='objective'?'active':''}`} onClick={()=>setActiveTab('objective')}>Objective</button>
          <button className={`tab-btn ${activeTab==='subjective'?'active':''}`} onClick={()=>setActiveTab('subjective')}>Subjective</button>
          <button className={`tab-btn ${activeTab==='results'?'active':''}`} onClick={()=>setActiveTab('results')}>Results</button>
        </div>

        <div className="tab-content">
          {loading && <div className="loading">Loading...</div>}

          {!loading && activeTab === 'objective' && (
            <>
              <ExamTable exams={groupedOmr.Live} type="Live" isSubjective={false} />
              <ExamTable exams={groupedOmr.Upcoming} type="Upcoming" isSubjective={false} />
              <ExamTable exams={groupedOmr.Completed} type="Completed" isSubjective={false} />
            </>
          )}

          {!loading && activeTab === 'subjective' && (
            <>
              <ExamTable exams={groupedSubj.Live} type="Live" isSubjective={true} />
              <ExamTable exams={groupedSubj.Upcoming} type="Upcoming" isSubjective={true} />
              <ExamTable exams={groupedSubj.Completed} type="Completed" isSubjective={true} />
            </>
          )}

          {!loading && activeTab === 'results' && (
            <div className="results-grid">
              <div className="table-wrapper">
                <h3 style={{padding:'10px'}}>Objective Results</h3>
                <table>
                  <thead><tr><th>Date</th><th>Subject</th><th>Score</th><th></th></tr></thead>
                  <tbody>
                    {results.omrResults.map(r => (
                      <tr key={r.paperId}>
                        <td>
                          <div className="exam-time">{r.examDateTimeStr}</div>
                          <div className="subject-cell">{r.subject}</div>
                        </td>
                        <td><span className="badge primary">{r.totalMarks}</span></td>
                        <td>
                          {r.isPublished
                            ? <button className="view-result-btn" onClick={()=>openResult(r)}>View</button>
                            : <span className="text-warning">Pub: {r.publishTimeStr}</span>
                          }
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="table-wrapper">
                <h3 style={{padding:'10px'}}>Subjective Results</h3>
                <table>
                  <thead><tr><th>Date/Subject</th><th>Files</th><th>Marks/Result</th></tr></thead>
                  <tbody>
                    {results.subjectiveResults.map(r => (
                      <tr key={r.paperId}>
                        <td>
                          <div className="exam-time">{r.examDateTimeStr}</div>
                          <div className="subject-cell">{r.subject}</div>
                        </td>
                        <td>
                          <div className="file-links">
                            {r.questionPdf && <button className="link-btn primary" onClick={()=>window.open(r.questionPdf,'_blank')}>Question Paper</button>}
                            {r.uploadedPdf && <button className="link-btn" onClick={()=>window.open(r.uploadedPdf,'_blank')}>My Copy</button>}
                            {r.checkedPdf && <button className="link-btn success" onClick={()=>window.open(r.checkedPdf,'_blank')}>Checked</button>}
                            {r.isAnswerKeyPublished && r.answerKeyUrl && <button className="link-btn warning" onClick={()=>window.open(r.answerKeyUrl,'_blank')}>Ans Key</button>}
                          </div>
                        </td>
                        <td>
                          <div style={{fontWeight:'bold', color:'#4f46e5'}}>Marks: {r.marks || "--"}</div>
                          <div className="text-secondary">Result: {r.examResult || "--"}</div>
                          <div style={{fontSize:'11px'}}>Rem: {r.remarks}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {showStartConfirm && (
          <div className="modal-overlay">
            <div className="modal small confirm-modal">
              <div className="modal-header"><h3>Start Exam?</h3></div>
              <div className="modal-body" style={{textAlign:'center', padding:'30px'}}>
                <p>Are you sure you want to start this test?</p>
                <p style={{fontSize:'12px', color:'red'}}>Timer will start immediately.</p>
                <div style={{display:'flex', gap:'10px', justifyContent:'center', marginTop:'20px'}}>
                  <button className="start-btn" onClick={proceedStartExam}>Yes, Start</button>
                  <button className="logout-btn" style={{background:'#f1f5f9', color:'#475569'}} onClick={()=>setShowStartConfirm(false)}>Cancel</button>
                </div>
              </div>
            </div>
          </div>
        )}

        {examLoading && (
          <div className="modal-overlay" style={{zIndex: 10000}}>
            <div style={{background:'white', padding:'20px', borderRadius:'10px', display:'flex', alignItems:'center', gap:'10px'}}>
              <i className="fa-solid fa-circle-notch fa-spin" style={{color:'#4f46e5', fontSize: '24px'}}></i>
              <span style={{fontWeight:500}}>Starting Exam...</span>
            </div>
          </div>
        )}

        {showResultModal && resultModalData && (
          <div className="modal-overlay" onClick={()=>setShowResultModal(false)}>
            <div className="modal" onClick={e=>e.stopPropagation()}>
              <div className="modal-header">
                <h3>Result Details</h3>
                <span className="close" onClick={()=>setShowResultModal(false)}>&times;</span>
              </div>
              <div className="modal-body">
                <div className="result-meta">
                  <div><strong>Date:</strong> {resultModalData.examDateTimeStr}</div>
                  <div><strong>Subject:</strong> {resultModalData.subject}</div>
                </div>

                <div className="stats-grid">
                  <div className="stat success"><span>{resultModalData.correct}</span><small>Correct</small></div>
                  <div className="stat danger"><span>{resultModalData.wrong}</span><small>Wrong</small></div>
                  <div className="stat muted"><span>{resultModalData.unans}</span><small>Unanswered</small></div>
                  <div className="stat primary"><span>{resultModalData.totalMarks}</span><small>Score</small></div>
                </div>

                {resultModalData.details.map((q, i) => (
                  <div key={i} className="omr-result-question">
                    <div className="omr-q-title">Q{i+1}. {q.question}</div>
                    {q.imageUrl && (
                      <div className="q-image-box">
                        <img src={q.imageUrl} alt="img" className="q-img" referrerPolicy="no-referrer" />
                      </div>
                    )}
                    <div className="omr-marks">You: <b>{q.answerGiven||'-'}</b> | Key: <b>{q.correct}</b> | Marks: {q.marks}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {showPassModal && (
          <div className="modal-overlay" onClick={()=>setShowPassModal(false)}>
            <div className="modal small" onClick={e=>e.stopPropagation()}>
              <div className="modal-header">
                <h3>Change Password</h3>
                <span className="close" onClick={()=>setShowPassModal(false)}>&times;</span>
              </div>
              <div className="modal-body">
                <div className="login-row">
                  <label>Current Password</label>
                  <div className="password-wrapper">
                    <input type={showOld?"text":"password"} value={passForm.old} onChange={e=>setPassForm({...passForm, old:e.target.value})}/>
                    <i className={`fa-regular ${showOld?"fa-eye-slash":"fa-eye"} password-toggle`} onClick={()=>setShowOld(!showOld)}></i>
                  </div>
                </div>

                <div className="login-row">
                  <label>New Password</label>
                  <div className="password-wrapper">
                    <input type={showNew?"text":"password"} value={passForm.new} onChange={e=>setPassForm({...passForm, new:e.target.value})}/>
                    <i className={`fa-regular ${showNew?"fa-eye-slash":"fa-eye"} password-toggle`} onClick={()=>setShowNew(!showNew)}></i>
                  </div>
                </div>

                <div className="login-row">
                  <label>Confirm Password</label>
                  <div className="password-wrapper">
                    <input type={showConfirm?"text":"password"} value={passForm.confirm} onChange={e=>setPassForm({...passForm, confirm:e.target.value})}/>
                    <i className={`fa-regular ${showConfirm?"fa-eye-slash":"fa-eye"} password-toggle`} onClick={()=>setShowConfirm(!showConfirm)}></i>
                  </div>
                </div>

                <button className="start-btn w-100" onClick={handleChangePassword}>Update</button>
              </div>
            </div>
          </div>
        )}

        {notification && (
          <div className={`notification ${notification.type}`}>
            <i className={`fa-solid ${
              notification.type==='success' ? 'fa-check-circle' :
              notification.type==='info' ? 'fa-circle-info' : 'fa-circle-exclamation'
            }`}></i>
            {notification.message}
          </div>
        )}
      </div>
    );
  }

  export default App;
