/* Attloc's public support contact (FR-DAT-03), the same as on attloc.com. */
export const SUPPORT = {
  email: 'admin@attloc.com',
  phoneDisplay: '+91 70131 47399',
  whatsappLink: 'https://wa.me/917013147399',
} as const;

/** Short answers shown on the Help page, by who is asking. */
export const HELP: Record<'office' | 'teacher' | 'parent', { q: string; a: string }[]> = {
  office: [
    {
      q: 'How do I add students?',
      a: 'Students > Add a student, or Students > Import to bring in an Excel sheet. Parents get the app with the mobile number you enter.',
    },
    {
      q: 'How do I record a fee payment?',
      a: 'Fees > Record a payment. Find the student, enter the amount and how it was paid, and print the receipt.',
    },
    {
      q: 'A parent cannot sign in.',
      a: 'Check their mobile number on the student profile. They sign in with that number and a code sent by SMS, then set a PIN.',
    },
    {
      q: 'How do I take attendance?',
      a: 'Class teachers mark it in the app each morning. Admins can mark or correct any day under Attendance.',
    },
  ],
  teacher: [
    {
      q: 'How do I mark attendance?',
      a: 'Open Attendance, choose your section and tap the children who are absent or late. Everyone else is present.',
    },
    {
      q: 'How do I send a notice?',
      a: 'Messages > Write a notice, choose your sections, and attach a photo or PDF if you need to.',
    },
  ],
  parent: [
    {
      q: 'Questions about fees, attendance or leave?',
      a: "Contact your child's school. The school's phone number is at the end of every message from the school.",
    },
    {
      q: 'I forgot my PIN.',
      a: 'On the sign-in screen tap Forgot PIN. We send a code to your mobile, then you set a new PIN.',
    },
    {
      q: 'I do not get notifications.',
      a: "Allow notifications for Attloc in your phone's settings, and keep the app signed in.",
    },
  ],
};
