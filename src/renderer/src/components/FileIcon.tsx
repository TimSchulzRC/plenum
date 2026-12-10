import { Document20Regular, DocumentPdf20Regular, DocumentText20Regular, FolderZip20Regular, Image20Regular, MusicNote220Regular, Video20Regular } from '@fluentui/react-icons'

const ICON_BY_EXT: [RegExp, () => JSX.Element][] = [
  [/^pdf$/, () => <DocumentPdf20Regular />],
  [/^(png|jpe?g|gif|bmp|webp|heic|svg|tiff?)$/, () => <Image20Regular />],
  [/^(mp4|mov|m4v|avi|mkv|webm)$/, () => <Video20Regular />],
  [/^(mp3|m4a|wav|aac|flac|ogg)$/, () => <MusicNote220Regular />],
  [/^(zip|7z|rar|gz|tgz|tar)$/, () => <FolderZip20Regular />],
  [/^(txt|md|csv|log|json|xml)$/, () => <DocumentText20Regular />]
]

// Symbol nach der Dateiendung, in der Dateiliste, der Vorschau und an Anhängen im Chat
export function FileIcon({ name }: { name: string }): JSX.Element {
  const ext = name.match(/\.([A-Za-z0-9]{1,10})$/)?.[1]?.toLowerCase() ?? ''
  const hit = ICON_BY_EXT.find(([re]) => re.test(ext))
  return <span className="drive-icon">{hit ? hit[1]() : <Document20Regular />}</span>
}
