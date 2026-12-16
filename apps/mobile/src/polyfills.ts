// Vor allem anderen: Hermes fehlt Intl.PluralRules, das tn() aus @shared/i18n für Einzahl und Mehrzahl braucht
import '@formatjs/intl-getcanonicallocales/polyfill.js'
import '@formatjs/intl-locale/polyfill.js'
import '@formatjs/intl-pluralrules/polyfill.js'
import '@formatjs/intl-pluralrules/locale-data/de.js'
import '@formatjs/intl-pluralrules/locale-data/en.js'
