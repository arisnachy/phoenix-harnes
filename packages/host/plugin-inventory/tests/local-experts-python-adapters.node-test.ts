import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { niftiInputName, volumeInputName, verifySegmentationReceipt, verifyEcgReceipt, verifyCardioReportReceipt,verifyEcgImageReportReceipt, verifyPdfReceipt, verifyWebpReceipt } from '../src/local-experts/python-adapters.ts'

const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
test('NIfTI input name follows real header not a user path or image',()=>{
  const nii=Buffer.alloc(348);nii.writeInt32LE(348,0);nii.write('n+1\0',344,'ascii')
  assert.equal(niftiInputName(nii),'input.nii')
  assert.equal(niftiInputName(Buffer.from([31,139,8,0,0,0,0,0,0,0])),'input.nii.gz')
  assert.throws(()=>niftiInputName(Buffer.from('not a volume')),/nifti/)
})
test('segmentation receipt must bind real mask, input and high-resolution CT/MR task',()=>{
  const mask=Buffer.from('mask fixture')
  const input=sha(Buffer.from('source'))
  const receipt={ status:'succeeded',medicalUse:'research-support-only',task:'total',internalResolutionMm:1.5,output:'mask.nii.gz',
    inputSha256:input,inputFormat:'nifti',convertedSha256:input,outputSha256:sha(mask),shape:[32,32,32],nonzeroVoxels:50,elapsedMs:1000 }
  assert.equal(verifySegmentationReceipt(receipt,'ct-volume',input,mask).nonzeroVoxels,50)
  for(const value of [{ ...receipt,task:'total_mr' },{ ...receipt,internalResolutionMm:3 },{ ...receipt,outputSha256:'bad' },{ ...receipt,nonzeroVoxels:0 }]) {
    assert.throws(()=>verifySegmentationReceipt(value,'ct-volume',input,mask),/receipt/)
  }
})
test('ECG worker receipt must match input, model and labels; returns only preliminary scores',()=>{
  const input=sha(Buffer.from('source'))
  const r={ medicalUse:'research-support-only',windowSeconds:5,durationSeconds:5,inputSha256:input,
    modelSha256:'f3e07588ee808d7e1e9e5608a997c9132883239518349f0565fd890590617b3d',
    labelSha256:'6ca84731ef17c92ce63169eb99e2378e3c7ecbbc7c802abd8cce0f376c3f90d5',
    scores:[Array.from({ length:17 },()=>0.1)],elapsedMs:2 }
  assert.equal(verifyEcgReceipt(r,input,5).windows[0]?.scores.length,17)
  assert.throws(()=>verifyEcgReceipt({ ...r,labelSha256:'wrong' },input,5),/receipt/)
  assert.throws(()=>verifyEcgReceipt({ ...r,durationSeconds:10 },input,5),/receipt/)
})

test('DICOM archive input and converted source evidence are separate from NIfTI masks',()=>{
  const zip=Buffer.from([0x50,0x4b,3,4,0,0,0,0])
  assert.equal(volumeInputName(zip),'input.zip')
  assert.throws(()=>niftiInputName(zip),/nifti/)
  const mask=Buffer.from('mask')
  const input=sha(zip)
  const receipt={ status:'succeeded',medicalUse:'research-support-only',task:'total',internalResolutionMm:1.5,output:'mask.nii.gz',
    inputSha256:input,inputFormat:'dicom-zip',convertedSha256:sha(Buffer.from('converted')),outputSha256:sha(mask),shape:[8,8,5],
    nonzeroVoxels:10,elapsedMs:20 }
  assert.equal(verifySegmentationReceipt(receipt,'ct-volume',input,mask,'input.zip').sourceFormat,'dicom-zip')
  assert.throws(()=>verifySegmentationReceipt({ ...receipt,convertedSha256:'bad' },'ct-volume',input,mask,'input.zip'),/receipt/)
  assert.throws(()=>verifySegmentationReceipt({ ...receipt,inputFormat:'nifti' },'ct-volume',input,mask,'input.zip'),/receipt/)
})

test('PDF conversion receipt must cover every exact ordered raster page and the text',()=>{
  const input=sha(Buffer.from('pdf'))
  const text=Buffer.from('Page 1/2; Page 2/2')
  const page=Buffer.from('89504e470d0a1a0a0000000d49484452000005fa000007bc','hex')
  const pages=[page,page]
  const receipt={ status:'succeeded',sourceSha256:input,pages:2,renderScale:2.5,textSha256:sha(text),
    images:pages.map((b,i)=>({ page:i+1,file:'page-'+(i+1)+'.png',sha256:sha(b),bytes:b.length,width:1530,height:1980 })) }
  assert.equal(verifyPdfReceipt(receipt,input,text,pages).pages,2)
  assert.throws(()=>verifyPdfReceipt({ ...receipt,pages:1 },input,text,pages),/pdf-receipt/)
  assert.throws(()=>verifyPdfReceipt({ ...receipt,images:[receipt.images[1],receipt.images[0]] },input,text,pages),/pdf-receipt/)
  assert.throws(()=>verifyPdfReceipt(receipt,input,Buffer.from('wrong'),pages),/pdf-receipt/)
})

test('WebP receipt binds exact original bytes, PNG bytes and unchanged geometry',()=>{
  const input=sha(Buffer.from('webp'))
  const png=Buffer.from('89504e470d0a1a0a0000000d494844520000000d00000007','hex')
  const receipt={ status:'succeeded',format:'png',sourceSha256:input,outputSha256:sha(png),width:13,height:7,bytes:png.length }
  assert.equal(verifyWebpReceipt(receipt,input,png).mime,'image/png')
  assert.throws(()=>verifyWebpReceipt({ ...receipt,width:12 },input,png),/webp-receipt/)
  assert.throws(()=>verifyWebpReceipt({ ...receipt,sourceSha256:'x' },input,png),/webp-receipt/)
})

test('cardio PDF receipt binds the complete signal and exact output bytes',()=>{
  const input=sha(Buffer.from('source'))
  const pdf=Buffer.from('%PDF-1.4\nreport\n%%EOF\n')
  const r={ medicalUse:'research-support-only',inputSha256:input,leadCount:12,durationSeconds:10,pages:3,bytes:pdf.length,reportSha256:sha(pdf) }
  assert.equal(verifyCardioReportReceipt(r,input,10,pdf).reportSha256,sha(pdf))
  assert.throws(()=>verifyCardioReportReceipt({ ...r,pages:2 },input,10,pdf),/cardio/)
  assert.throws(()=>verifyCardioReportReceipt(r,'b'.repeat(64),10,pdf),/cardio/)
  assert.throws(()=>verifyCardioReportReceipt(r,input,10,Buffer.from('%PDF-fake')),/cardio/)
})

test('photo report receipt binds original image, PDF, specialist execution and abstains on small raster',()=>{
  const pdf=Buffer.from('%PDF-1.4 mock report bytes\n%%EOF')
  const inputHash='a'.repeat(64)
  const receipt={ medicalUse:'research-support-only',sourceSha256:inputHash,reportSha256:createHash('sha256').update(pdf).digest('hex'),bytes:pdf.length,pages:1,resolution:[576,300],contrastRange:255,status:'insufficient-image-resolution',specialistExecuted:true,modelObservationsIncluded:false,measurements:null,anatomicalLocalization:null }
  assert.equal(verifyEcgImageReportReceipt(receipt,inputHash,pdf).status,'insufficient-image-resolution')
  assert.throws(()=>verifyEcgImageReportReceipt({ ...receipt,specialistExecuted:false },inputHash,pdf))
  assert.throws(()=>verifyEcgImageReportReceipt({ ...receipt,modelObservationsIncluded:true },inputHash,pdf))
  assert.throws(()=>verifyEcgImageReportReceipt({ ...receipt,measurements:{ pr:120 } },inputHash,pdf))
})
