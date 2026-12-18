import DemoBookingApp from '../../../components/carequeue/DemoBookingApp'

export const metadata = {
  title: 'Book Doctor Appointment · CareQueue',
  description: 'Schedule a live consultation slot with your doctor'
}

export default async function ClinicBookPage({ params }) {
  const resolvedParams = await params
  const clinicSlug = resolvedParams?.clinicSlug || ''
  return <DemoBookingApp initialClinicSlug={clinicSlug} />
}

