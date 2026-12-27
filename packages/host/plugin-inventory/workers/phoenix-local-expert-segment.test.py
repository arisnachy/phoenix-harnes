import importlib.util
import tempfile
import unittest
from pathlib import Path
import nibabel as nib
import numpy as np

spec=importlib.util.spec_from_file_location("worker",Path(__file__).with_name("phoenix-local-expert-segment.py"))
worker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

class SegmentContractTests(unittest.TestCase):
    def test_strict_tasks(self):
        self.assertEqual(worker.task_for("ct-volume"),"total")
        self.assertEqual(worker.task_for("mr-volume"),"total_mr")
        with self.assertRaises(ValueError): worker.task_for("image")

    def test_volume_not_flat_image_or_unknown_units(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"input.nii.gz"
            def write(shape,units):
                obj=nib.Nifti1Image(np.ones(shape,dtype=np.float32),np.diag([1,1,1,1]))
                if units: obj.header.set_xyzt_units(units)
                nib.save(obj,p)
            write((8,8),"mm")
            with self.assertRaises(ValueError): worker.inspect_volume(p)
            write((8,8,8),None)
            with self.assertRaises(ValueError): worker.inspect_volume(p)
            write((8,8,8),"mm")
            obj=worker.inspect_volume(p)
            self.assertEqual(obj.shape,(8,8,8))

    def test_mask_must_preserve_geometry_and_have_integer_labels(self):
        affine=np.eye(4)
        reference=nib.Nifti1Image(np.zeros((8,8,8),dtype=np.float32),affine)
        mask=np.zeros((8,8,8),dtype=np.uint8)
        with self.assertRaises(ValueError): worker.validate_mask(reference,nib.Nifti1Image(mask,affine))
        mask[1,2,3]=1
        self.assertEqual(worker.validate_mask(reference,nib.Nifti1Image(mask,affine)),1)
        wrong=affine.copy();wrong[0,3]=2
        with self.assertRaises(ValueError): worker.validate_mask(reference,nib.Nifti1Image(mask,wrong))
        with self.assertRaises(ValueError): worker.validate_mask(reference,nib.Nifti1Image(mask.astype(np.float32)*0.5,affine))


    def make_dicom_zip(self, path, *, mixed=False, traversal=False, modality="CT"):
        from io import BytesIO
        from zipfile import ZipFile
        from pydicom.dataset import FileDataset, FileMetaDataset
        from pydicom.uid import ExplicitVRLittleEndian, CTImageStorage, MRImageStorage, generate_uid
        series, study, frame = generate_uid(), generate_uid(), generate_uid()
        with ZipFile(path,"w") as archive:
            for i in range(5):
                uid=generate_uid()
                meta=FileMetaDataset()
                meta.TransferSyntaxUID=ExplicitVRLittleEndian
                meta.MediaStorageSOPClassUID=CTImageStorage if modality=="CT" else MRImageStorage
                meta.MediaStorageSOPInstanceUID=uid
                ds=FileDataset(None,{},file_meta=meta,preamble=b"\0"*128)
                ds.SOPClassUID=meta.MediaStorageSOPClassUID; ds.SOPInstanceUID=uid
                ds.SeriesInstanceUID=generate_uid() if mixed and i==4 else series
                ds.StudyInstanceUID=study; ds.FrameOfReferenceUID=frame
                ds.Modality=modality; ds.Manufacturer="Synthetic"
                ds.InstanceNumber=i+1
                ds.ImageOrientationPatient=[1,0,0,0,1,0]
                ds.ImagePositionPatient=[0,0,i*2]
                ds.PixelSpacing=[1,1]; ds.SliceThickness=2
                ds.Rows=8; ds.Columns=8; ds.SamplesPerPixel=1
                ds.PhotometricInterpretation="MONOCHROME2"
                ds.BitsAllocated=16; ds.BitsStored=16; ds.HighBit=15; ds.PixelRepresentation=1
                ds.RescaleSlope=1; ds.RescaleIntercept=-1000
                ds.PixelData=np.full((8,8),i+1000,dtype="<i2").tobytes()
                buf=BytesIO(); ds.save_as(buf,enforce_file_format=True)
                archive.writestr("../escape.dcm" if traversal and i==0 else f"series/{i}.dcm",buf.getvalue())

    def test_single_series_dicom_conversion_preserves_geometry_and_intensity(self):
        with tempfile.TemporaryDirectory() as d:
            job=Path(d); source=job/"input.zip"
            self.make_dicom_zip(source)
            converted=worker.convert_dicom_zip(source,"ct-volume",job)
            volume=worker.inspect_volume(converted)
            self.assertEqual(volume.shape,(8,8,5))
            self.assertTrue(np.allclose(volume.header.get_zooms(),[1,1,2]))
            self.assertTrue(np.allclose(np.asanyarray(volume.dataobj)[0,0,:],[0,1,2,3,4]))

    def test_conventional_mr_series_converts_without_changing_geometry(self):
        with tempfile.TemporaryDirectory() as d:
            job=Path(d); source=job/"input.zip"
            self.make_dicom_zip(source,modality="MR")
            volume=worker.inspect_volume(worker.convert_dicom_zip(source,"mr-volume",job))
            self.assertEqual(volume.shape,(8,8,5))
            self.assertTrue(np.allclose(volume.header.get_zooms(),[1,1,2]))

    def test_dicom_rejects_mixed_series_traversal_and_wrong_modality(self):
        for mode in ("mixed","traversal","wrong-modality"):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as d:
                job=Path(d); source=job/"input.zip"
                self.make_dicom_zip(source,mixed=mode=="mixed",traversal=mode=="traversal")
                with self.assertRaises(ValueError):
                    worker.convert_dicom_zip(source,"mr-volume" if mode=="wrong-modality" else "ct-volume",job)
                self.assertFalse((job/"input.nii.gz").exists())

if __name__=="__main__":unittest.main()
