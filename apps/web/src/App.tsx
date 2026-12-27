import { Help } from './pages/Help';
import { PlatformDashboard } from './pages/PlatformDashboard';
import { Link, Navigate, NavLink, Route, Routes } from 'react-router';
import { useSession } from './session';
import { ClassesTeachers } from './pages/ClassesTeachers';
import { DocumentTypes } from './pages/DocumentTypes';
import { AttendanceHome, AttendanceRegister, MarkAttendance } from './pages/Attendance';
import { LeaveRequestsPage } from './pages/Leave';
import { MessagesPage } from './pages/Messages';
import { PlanPage } from './pages/Plan';
import { TestCheckout } from './pages/PayOnline';
import { AuditLogPage, DataPrivacyPage } from './pages/DataPrivacy';
import { InvitesPage, StopInvites } from './pages/Invites';
import { OfficeDashboard } from './pages/Dashboard';
import { PlatformPlans } from './pages/PlatformPlans';
import { PlatformSchool, PlatformSchools } from './pages/PlatformSchools';
import { InvoiceView } from './pages/Invoice';
import {
  ChildAttendance,
  ChildFees,
  ChildLeave,
  ParentConcerns,
  ParentHome,
  ParentNotices,
  ParentShell,
} from './pages/Parent';
import { StaffLeavePage } from './pages/StaffLeave';
import { CheckinScreen, StaffAttendancePage } from './pages/StaffAttendance';
import { FeesHome, Receipt, RecordPayment } from './pages/Fees';
import { FeeStructure } from './pages/FeeStructure';
import { EnquiryList, EnquiryPage, NewEnquiry } from './pages/Enquiries';
import { Holidays } from './pages/Holidays';
import { Register } from './pages/Register';
import { Rollover } from './pages/Rollover';
import { SetupClasses, SetupProfile, SetupYear } from './pages/Setup';
import { SignIn } from './pages/SignIn';
import { Staff } from './pages/Staff';
import { StaffImport } from './pages/StaffImport';
import { StudentImport } from './pages/StudentImport';
import { AddStudent, StudentList, StudentProfilePage } from './pages/Students';

/** Signed in and working in one school: the office shell. */
function Shell({ children }: { children: React.ReactNode }) {
  const { me, schoolId, roles, signOut } = useSession();
  const isAdmin = roles.includes('admin');
  const school = me?.memberships.find((m) => m.schoolId === schoolId);
  return (
    <div className="page">
      <div className="topbar">
        <div className="title">Attloc · {school?.schoolName}</div>
        <nav className="nav" aria-label="Main">
          <NavLink to="/home">Home</NavLink>
          <NavLink to="/students">Students</NavLink>
          <NavLink to="/attendance">Attendance</NavLink>
          <NavLink to="/messages">Messages</NavLink>
          {(isAdmin || roles.includes('accountant')) && <NavLink to="/fees">Fees</NavLink>}
          {(isAdmin || roles.includes('accountant')) && (
            <NavLink to="/enquiries">Enquiries</NavLink>
          )}
          {isAdmin && <NavLink to="/setup/profile">Setup</NavLink>}
          {isAdmin && <NavLink to="/settings/classes">Classes and teachers</NavLink>}
          {isAdmin && <NavLink to="/settings/holidays">Holidays</NavLink>}
          {isAdmin && <NavLink to="/settings/next-year">Next year</NavLink>}
          {isAdmin && <NavLink to="/settings/papers">Admission papers</NavLink>}
          {(isAdmin || roles.includes('accountant')) && (
            <NavLink to="/settings/staff">Staff</NavLink>
          )}
          {(isAdmin || roles.includes('accountant')) && <NavLink to="/settings/plan">Plan</NavLink>}
          {(isAdmin || roles.includes('accountant')) && (
            <NavLink to="/settings/invites">App invitations</NavLink>
          )}
          {isAdmin && <NavLink to="/settings/data">Data and privacy</NavLink>}
          {isAdmin && <NavLink to="/settings/audit-log">Audit log</NavLink>}
          {me && me.memberships.length > 1 && <Link to="/schools">Switch school</Link>}
          {me?.platformRole && <a href="/platform">Super Admin</a>}
          <NavLink to="/help">Help</NavLink>
          <button className="link" onClick={() => void signOut()}>
            Sign out
          </button>
        </nav>
      </div>
      {children}
    </div>
  );
}

function Home() {
  const { me, roles } = useSession();
  return (
    <Shell>
      <div className="card">
        <h1>Welcome, {me?.user.displayName ?? 'there'}</h1>
        {roles.includes('admin') || roles.includes('accountant') ? (
          <OfficeDashboard />
        ) : (
          <div>
            Mark today&apos;s attendance on the <Link to="/attendance">Attendance</Link> page.
          </div>
        )}
      </div>
    </Shell>
  );
}

function PickSchool() {
  const { me, pickSchool } = useSession();
  return (
    <div className="page narrow">
      <div className="brand">Attloc</div>
      <div className="card">
        <h2>Choose a school</h2>
        {me?.memberships.map((m) => (
          <button key={m.schoolId} className="secondary" onClick={() => pickSchool(m.schoolId)}>
            {m.schoolName} · {m.roles.join(', ')}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Super Admin (Attloc staff) pages. */
function PlatformShell() {
  const { me, signOut } = useSession();
  return (
    <div className="page">
      <div className="topbar">
        <div className="title">Attloc · Super Admin</div>
        <nav className="nav" aria-label="Super Admin">
          <NavLink to="/platform" end>
            Overview
          </NavLink>
          <NavLink to="/platform/schools" end>
            Schools
          </NavLink>
          <NavLink to="/platform/plans">Plans and offers</NavLink>
          {me && me.memberships.length > 0 && <a href="/home">My school</a>}
          <button className="link" onClick={() => void signOut()}>
            Sign out
          </button>
        </nav>
      </div>
      <Routes>
        <Route path="/platform" element={<PlatformDashboard />} />
        <Route path="/platform/plans" element={<PlatformPlans />} />
        <Route path="/platform/schools" element={<PlatformSchools />} />
        <Route path="/platform/schools/:id" element={<PlatformSchool />} />
        <Route path="*" element={<Navigate to="/platform" replace />} />
      </Routes>
    </div>
  );
}

export function App() {
  const { me, loading, schoolId, roles } = useSession();
  const membershipId = me?.memberships.find((m) => m.schoolId === schoolId)?.membershipId;

  // The office check-in screen signs in with its own screen link, not a person.
  if (window.location.pathname === '/checkin-screen') return <CheckinScreen />;
  // A parent's stop link from an app invitation needs no sign-in.
  if (window.location.pathname === '/stop') return <StopInvites />;
  if (loading) return <div className="page narrow">Loading…</div>;

  if (!me) {
    return (
      <Routes>
        <Route path="/register" element={<Register />} />
        <Route path="*" element={<SignIn />} />
      </Routes>
    );
  }

  // Attloc's Super Admin pages work without choosing a school.
  if (me.platformRole && (window.location.pathname.startsWith('/platform') || !schoolId)) {
    return <PlatformShell />;
  }

  if (!schoolId) {
    if (me.memberships.length === 0) {
      return (
        <div className="page narrow">
          <div className="card">
            <h2>No school yet</h2>
            <div>Your number is not linked to an active school. Please ask your school office.</div>
          </div>
        </div>
      );
    }
    return <PickSchool />;
  }

  // Parents (and nothing else in this school) get the parent screens (CHG-07).
  if (roles.length > 0 && roles.every((r) => r === 'parent')) {
    const page = (el: React.ReactNode) => <ParentShell>{el}</ParentShell>;
    return (
      <Routes>
        <Route path="/children" element={page(<ParentHome />)} />
        <Route path="/children/:id/attendance" element={page(<ChildAttendance />)} />
        <Route path="/children/:id/fees" element={page(<ChildFees />)} />
        <Route path="/children/:id/leave" element={page(<ChildLeave />)} />
        <Route path="/pay/test/:orderId" element={page(<TestCheckout />)} />
        <Route
          path="/receipts/:id"
          element={page(<Receipt path="/v1/parent/receipts" asParent />)}
        />
        <Route path="/notices" element={page(<ParentNotices />)} />
        <Route path="/concerns" element={page(<ParentConcerns />)} />
        <Route path="/help" element={page(<Help />)} />
        <Route path="/privacy" element={<ParentShell privacy>{null}</ParentShell>} />
        <Route path="/schools" element={<PickSchool />} />
        <Route path="*" element={<Navigate to="/children" replace />} />
      </Routes>
    );
  }

  const isAdmin = roles.includes('admin');
  const canSeeStaff = isAdmin || roles.includes('accountant');
  return (
    <Routes>
      <Route path="/home" element={<Home />} />
      <Route
        path="/help"
        element={
          <Shell>
            <Help />
          </Shell>
        }
      />
      <Route path="/schools" element={<PickSchool />} />
      <Route
        path="/attendance"
        element={
          <Shell>
            <AttendanceHome />
          </Shell>
        }
      />
      <Route
        path="/messages"
        element={
          <Shell>
            <MessagesPage />
          </Shell>
        }
      />
      <Route
        path="/attendance/leave"
        element={
          <Shell>
            <LeaveRequestsPage />
          </Shell>
        }
      />
      {canSeeStaff && (
        <Route
          path="/attendance/staff"
          element={
            <Shell>
              <StaffAttendancePage />
            </Shell>
          }
        />
      )}
      <Route
        path="/attendance/staff-leave"
        element={
          <Shell>
            <StaffLeavePage />
          </Shell>
        }
      />
      <Route
        path="/attendance/:id"
        element={
          <Shell>
            <MarkAttendance />
          </Shell>
        }
      />
      <Route
        path="/attendance/:id/register"
        element={
          <Shell>
            <AttendanceRegister />
          </Shell>
        }
      />
      <Route
        path="/students"
        element={
          <Shell>
            <StudentList canAdd={canSeeStaff} />
          </Shell>
        }
      />
      {canSeeStaff && (
        <>
          <Route
            path="/fees"
            element={
              <Shell>
                <FeesHome />
              </Shell>
            }
          />
          <Route
            path="/fees/structure"
            element={
              <Shell>
                <FeeStructure />
              </Shell>
            }
          />
          <Route
            path="/fees/pay"
            element={
              <Shell>
                <RecordPayment />
              </Shell>
            }
          />
          <Route
            path="/fees/receipts/:id"
            element={
              <Shell>
                <Receipt />
              </Shell>
            }
          />
          <Route
            path="/enquiries"
            element={
              <Shell>
                <EnquiryList />
              </Shell>
            }
          />
          <Route
            path="/enquiries/new"
            element={
              <Shell>
                <NewEnquiry />
              </Shell>
            }
          />
          <Route
            path="/enquiries/:id"
            element={
              <Shell>
                <EnquiryPage />
              </Shell>
            }
          />
        </>
      )}
      {canSeeStaff && (
        <Route
          path="/students/import"
          element={
            <Shell>
              <StudentImport isAdmin={isAdmin} />
            </Shell>
          }
        />
      )}
      {canSeeStaff && (
        <Route
          path="/students/new"
          element={
            <Shell>
              <AddStudent isAdmin={isAdmin} />
            </Shell>
          }
        />
      )}
      <Route
        path="/students/:id"
        element={
          <Shell>
            <StudentProfilePage isAdmin={isAdmin} isOffice={canSeeStaff} />
          </Shell>
        }
      />
      {isAdmin && (
        <>
          <Route path="/setup/profile" element={<SetupProfile />} />
          <Route path="/setup/year" element={<SetupYear />} />
          <Route path="/setup/classes" element={<SetupClasses />} />
          <Route
            path="/settings/classes"
            element={
              <Shell>
                <ClassesTeachers />
              </Shell>
            }
          />
          <Route
            path="/settings/staff/import"
            element={
              <Shell>
                <StaffImport />
              </Shell>
            }
          />
          <Route
            path="/settings/papers"
            element={
              <Shell>
                <DocumentTypes />
              </Shell>
            }
          />
          <Route
            path="/settings/next-year"
            element={
              <Shell>
                <Rollover />
              </Shell>
            }
          />
          <Route
            path="/settings/holidays"
            element={
              <Shell>
                <Holidays />
              </Shell>
            }
          />
        </>
      )}
      {canSeeStaff && (
        <Route
          path="/settings/plan/invoices/:id"
          element={
            <Shell>
              <InvoiceView path="/v1/billing/invoices" back="/settings/plan" />
            </Shell>
          }
        />
      )}
      {canSeeStaff && (
        <Route
          path="/settings/plan/pay/:orderId"
          element={
            <Shell>
              <TestCheckout school />
            </Shell>
          }
        />
      )}
      {canSeeStaff && (
        <Route
          path="/settings/invites"
          element={
            <Shell>
              <InvitesPage />
            </Shell>
          }
        />
      )}
      {canSeeStaff && (
        <Route
          path="/settings/plan"
          element={
            <Shell>
              <PlanPage />
            </Shell>
          }
        />
      )}
      {canSeeStaff && (
        <Route
          path="/settings/staff"
          element={
            <Shell>
              <Staff canEdit={isAdmin} myMembershipId={membershipId} />
            </Shell>
          }
        />
      )}
      {isAdmin && (
        <Route
          path="/settings/data"
          element={
            <Shell>
              <DataPrivacyPage />
            </Shell>
          }
        />
      )}
      {isAdmin && (
        <Route
          path="/settings/audit-log"
          element={
            <Shell>
              <AuditLogPage />
            </Shell>
          }
        />
      )}
      <Route path="*" element={<Navigate to="/home" replace />} />
    </Routes>
  );
}
