import assert from 'node:assert/strict'
import { test } from 'node:test'
import { driveFileLink, fileNameFromUrl, isDriveUrl, isSharePointUrl } from '../src/shared/drive-links.ts'

test('SharePoint-Adressen: nur https unter sharepoint.com', () => {
  assert.equal(isSharePointUrl('https://contoso.sharepoint.com/sites/A/Shared%20Documents/a.mp4'), true)
  assert.equal(isSharePointUrl('https://contoso-my.sharepoint.com/personal/x/Documents/a.mp4'), true)
  // Mandanten aus der früheren Microsoft Cloud Deutschland; Teams liefert Pfade mit echten Leerzeichen
  assert.equal(isSharePointUrl('https://contoso.sharepoint.de/sites/A/Freigegebene Dokumente/Allgemein/a.mp4'), true)
  assert.equal(isSharePointUrl('https://contoso-my.sharepoint.de/personal/x/Documents/a.mp4'), true)
  assert.equal(isSharePointUrl('https://contoso.sharepoint.de.evil.example/a.mp4'), false)
  assert.equal(isSharePointUrl('http://contoso.sharepoint.com/a.mp4'), false)
  assert.equal(isSharePointUrl('https://sharepoint.com.evil.example/a.mp4'), false)
  assert.equal(isSharePointUrl('https://evilsharepoint.com/a.mp4'), false)
  assert.equal(isSharePointUrl('kein link'), false)
  // Private OneDrive-Links löst Graph auch auf, die App öffnet sie aber nicht selbst
  assert.equal(isDriveUrl('https://1drv.ms/v/s!abc'), true)
  assert.equal(isDriveUrl('https://onedrive.live.com/?id=x'), true)
  assert.equal(isDriveUrl('https://example.com/a.mp4'), false)
  assert.equal(driveFileLink('https://1drv.ms/v/s!abc'), null)
})

test('Links im Text: Dateien ja, Seiten, Ordner und Listen nicht', () => {
  // Freigabelinks für Dateien bleiben, wie sie sind
  const share = 'https://contoso.sharepoint.com/:v:/s/Vertrieb/EAbcDef?e=Xy12'
  assert.equal(driveFileLink(share), share)
  assert.equal(driveFileLink('https://contoso-my.sharepoint.com/:w:/g/personal/x/EAbc'), 'https://contoso-my.sharepoint.com/:w:/g/personal/x/EAbc')
  assert.equal(driveFileLink('https://contoso.sharepoint.com/:f:/s/Vertrieb/EAbc'), null)
  assert.equal(driveFileLink('https://contoso.sharepoint.com/:o:/s/Vertrieb/EAbc'), null)
  // Ordner und Loop auch dann nicht, wenn der letzte Teil wie eine Endung aussieht; Weiterleitungen auf Doc.aspx nicht
  assert.equal(driveFileLink('https://contoso.sharepoint.com/:f:/r/sites/Vertrieb/Shared%20Documents/Release%201.0?csf=1&web=1&e=x'), null)
  assert.equal(driveFileLink('https://contoso-my.sharepoint.com/:fl:/g/personal/x/EAbc.x?nav=1'), null)
  assert.equal(driveFileLink('https://contoso.sharepoint.com/:w:/r/sites/Vertrieb/_layouts/15/Doc.aspx?sourcedoc=%7Babc%7D&file=a.docx'), null)
  // Weiterleitung mit Dateipfad: wie der direkte Pfad
  assert.equal(
    driveFileLink('https://contoso.sharepoint.com/:w:/r/sites/Team/Shared%20Documents/Plan.docx?d=w123&csf=1&web=1'),
    'https://contoso.sharepoint.com/sites/Team/Shared%20Documents/Plan.docx'
  )
  // Direkter Pfad: ohne Abfrage (etwa ?web=1)
  assert.equal(
    driveFileLink('https://contoso.sharepoint.com/sites/Vertrieb/Shared%20Documents/General/Clip%201.mp4?web=1#x'),
    'https://contoso.sharepoint.com/sites/Vertrieb/Shared%20Documents/General/Clip%201.mp4'
  )
  // Video in Stream: der Pfad steht in id
  assert.equal(
    driveFileLink('https://contoso.sharepoint.com/sites/Vertrieb/_layouts/15/stream.aspx?id=%2Fsites%2FVertrieb%2FShared%20Documents%2FClip%201.mp4&ga=1'),
    'https://contoso.sharepoint.com/sites/Vertrieb/Shared%20Documents/Clip%201.mp4'
  )
  // Seiten, Ordner, Einstellungen
  assert.equal(driveFileLink('https://contoso.sharepoint.com/sites/Vertrieb/SitePages/Home.aspx'), null)
  assert.equal(driveFileLink('https://contoso.sharepoint.com/sites/Vertrieb/Shared%20Documents/General'), null)
  assert.equal(driveFileLink('https://contoso.sharepoint.com/sites/Vertrieb/_layouts/15/viewlsts.aspx'), null)
  assert.equal(driveFileLink('https://contoso.sharepoint.com/sites/Vertrieb/_layouts/15/Doc.aspx?sourcedoc=%7Babc%7D&file=a.docx'), null)
  assert.equal(driveFileLink('https://contoso.sharepoint.com/sites/Vertrieb/_layouts/15/stream.aspx?id=%2Fsites%2FVertrieb'), null)
  assert.equal(driveFileLink('https://example.com/clip.mp4'), null)
  assert.equal(driveFileLink('https://contoso.sharepoint.com/sites/Vertrieb/.hidden'), null)
})

test('Dateiname aus dem Link, bei Freigabelinks erst von Graph', () => {
  assert.equal(fileNameFromUrl('https://contoso.sharepoint.com/sites/A/Shared%20Documents/Clip%201.mp4'), 'Clip 1.mp4')
  assert.equal(fileNameFromUrl('https://contoso.sharepoint.com/sites/A/_layouts/15/stream.aspx?id=%2Fsites%2FA%2FClip.mp4'), 'Clip.mp4')
  assert.equal(fileNameFromUrl('https://contoso.sharepoint.com/:v:/s/A/EAbc'), undefined)
  assert.equal(fileNameFromUrl('https://contoso.sharepoint.com/sites/A/Shared%20Documents'), undefined)
})
