// Plenum-Konto nachträglich anmelden, wenn die App bisher nur direkte Microsoft-Konten hat
import { router } from 'expo-router'
import { SignInForm } from '../../ui/sign-in-form'

export default function PlenumSignInScreen() {
  return <SignInForm onSignedIn={() => router.back()} />
}
