const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const piexif = require('piexifjs');
const fs = require('fs');
const path = require('path');
const exifParser = require('exif-parser');
const cors = require('cors');

const app = express();
const port = 3000;

// Enable CORS
app.use(cors());

// Set up multer for file uploads
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(__dirname, 'uploads');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    cb(null, Date.now() + '-' + file.originalname);
  }
});

const upload = multer({ storage: storage });

// Serve static files from the "uploads" directory
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
// Serve the frontend files
app.use(express.static(__dirname));

// Parse JSON bodies (to handle metadata)
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// API endpoint to upload the image and geotag it with metadata
app.post('/geotag', upload.single('image'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ message: 'No image uploaded' });
  }

  // Extract metadata from request body
  const { latitude, longitude, description, tags, title, subject } = req.body;

  // The uploaded image buffer
  let imageBuffer = fs.readFileSync(req.file.path);

  try {
    // Modify EXIF data (geotag the image)
    let exifObj;
    try {
      exifObj = piexif.load(imageBuffer.toString('binary'));
    } catch (e) {
      // If the image doesn't have existing EXIF data, create empty EXIF data
      exifObj = {
        "0th": {},
        "Exif": {},
        "GPS": {},
        "Interop": {},
        "1st": {},
        "thumbnail": null
      };
    }
    
    // Add GPS data
    if (latitude && longitude) {
      const latNum = parseFloat(latitude);
      const lonNum = parseFloat(longitude);
      
      if (!isNaN(latNum) && !isNaN(lonNum)) {
        // Set GPS version
        exifObj["GPS"][piexif.GPSIFD.GPSVersionID] = [2, 2, 0, 0];
        
        // Set latitude reference (N/S)
        exifObj["GPS"][piexif.GPSIFD.GPSLatitudeRef] = latNum >= 0 ? "N" : "S";
        
        // Set longitude reference (E/W)
        exifObj["GPS"][piexif.GPSIFD.GPSLongitudeRef] = lonNum >= 0 ? "E" : "W";
        
        // Format coordinates exactly like the reference image
        // Parse the degrees, minutes, seconds precisely
        const latAbs = Math.abs(latNum);
        const latDeg = Math.floor(latAbs);
        const latMin = Math.floor((latAbs - latDeg) * 60);
        const latSec = ((latAbs - latDeg) * 60 - latMin) * 60 * 10000000;
        
        const lonAbs = Math.abs(lonNum);
        const lonDeg = Math.floor(lonAbs);
        const lonMin = Math.floor((lonAbs - lonDeg) * 60);
        const lonSec = ((lonAbs - lonDeg) * 60 - lonMin) * 60 * 10000000;
        
        // Set latitude and longitude in EXIF format with high precision
        exifObj["GPS"][piexif.GPSIFD.GPSLatitude] = [
          [latDeg, 1], 
          [latMin, 1], 
          [Math.round(latSec), 10000000]
        ];
        
        exifObj["GPS"][piexif.GPSIFD.GPSLongitude] = [
          [lonDeg, 1], 
          [lonMin, 1], 
          [Math.round(lonSec), 10000000]
        ];
        
        // Add map datum
        exifObj["GPS"][piexif.GPSIFD.GPSMapDatum] = "WGS-84";
      }
    }
    
    // Set specific Windows Properties metadata fields

    // Title - proper Windows Title field
    if (title) {
      try {
        // Windows Title field
        exifObj["0th"][piexif.ImageIFD.XPTitle] = encodeString(title);
      } catch (err) {
        console.error("Error setting Title:", err);
        // Fallback to standard field
        exifObj["0th"][piexif.ImageIFD.ImageDescription] = title;
      }
    }
    
    // Subject - proper Windows Subject field
    if (subject) {
      try {
        // Windows Subject field
        exifObj["0th"][piexif.ImageIFD.XPSubject] = encodeString(subject);
      } catch (err) {
        console.error("Error setting Subject:", err);
        // Fallback to standard field
        exifObj["0th"][piexif.ImageIFD.Make] = subject;
      }
    }
    
    // Tags - proper Windows Tags field
    if (tags) {
      try {
        // Windows Tags/Keywords field
        exifObj["0th"][piexif.ImageIFD.XPKeywords] = encodeString(tags);
      } catch (err) {
        console.error("Error setting Tags:", err);
        // Fallback to standard field
        exifObj["0th"][piexif.ImageIFD.Software] = tags;
      }
    }
    
    // Description/Comments
    if (description) {
      try {
        // Windows Comments field
        exifObj["0th"][piexif.ImageIFD.XPComment] = encodeString(description);
      } catch (err) {
        console.error("Error setting Comment:", err);
        // Fallback to standard field
        exifObj["0th"][piexif.ImageIFD.Copyright] = description;
      }
    }

    // Convert EXIF data to binary and insert it into the image
    const exifBinary = piexif.dump(exifObj);
    const newImageData = piexif.insert(exifBinary, imageBuffer.toString('binary'));
    
    // Create a unique output filename
    const newImagePath = path.join(__dirname, 'uploads', 'geotagged-' + req.file.filename);
    
    // Write the new image
    fs.writeFileSync(newImagePath, newImageData, 'binary');
    
    // Clean up the original uploaded file
    fs.unlinkSync(req.file.path);

    // Construct the response data with the correct URL
    return res.json({
      message: 'Image geotagged successfully!',
      imageUrl: `http://localhost:${port}/uploads/geotagged-${req.file.filename}`,
      title: title || 'N/A',
      subject: subject || 'N/A',
      keywords: tags || 'N/A',
      description: description || 'N/A',
      latitude: latitude || 'N/A',
      longitude: longitude || 'N/A',
    });
  } catch (error) {
    console.error('Error processing image:', error);
    return res.status(500).json({ message: `Error geotagging the image: ${error.message}` });
  }
});

// Helper function to encode strings for Windows XP fields
function encodeString(str) {
  // Create an array of bytes representing the string in UTF-16LE
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    bytes.push(code & 0xff);
    bytes.push((code >> 8) & 0xff);
  }
  // Add null terminator
  bytes.push(0);
  bytes.push(0);
  return bytes;
}

// Add an endpoint to download the geotagged image
app.get('/download/:filename', (req, res) => {
  const filename = req.params.filename;
  const filePath = path.join(__dirname, 'uploads', filename);
  
  // Check if file exists
  if (fs.existsSync(filePath)) {
    // Set Content-Disposition header to trigger download
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'image/jpeg');
    
    // Stream the file to the response
    const fileStream = fs.createReadStream(filePath);
    fileStream.pipe(res);
  } else {
    res.status(404).json({ message: 'File not found' });
  }
});

// Start the server
app.listen(port, () => {
  console.log(`Geoimgr backend is running at http://localhost:${port}`);
});
