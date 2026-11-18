import sys
import json

# Protocol lines go to the real stdout; anything libraries print goes to stderr so it
# cannot desynchronise the one-line-per-frame protocol with the Electron app.
PROTOCOL_OUT = sys.stdout
sys.stdout = sys.stderr

import base64
import cv2
import numpy as np
import logging
import os
from pathlib import Path
from ultralytics import YOLO

logging.basicConfig(stream=sys.stderr, level=logging.INFO)
logger = logging.getLogger('mudra_inference')

def main():
    try:
        # Get absolute path to model file
        script_dir = Path(__file__).parent
        model_path = script_dir / 'models' / 'final.pt'
        
        logger.info(f"Script directory: {script_dir}")
        logger.info(f"Model path: {model_path}")
        
        # Check if model file exists
        if not model_path.exists():
            logger.error(f"Model file not found at: {model_path}")
            logger.error(f"Please ensure final.pt is in the ml/models/ directory")
            print(json.dumps({"error": f"Model file not found: {model_path}"}), file=PROTOCOL_OUT, flush=True)
            sys.exit(1)
        
        # Load model
        logger.info(f"Loading model from {model_path}...")
        model = YOLO(str(model_path))
        logger.info("Model loaded successfully")

        # Ready signal
        print("READY", file=PROTOCOL_OUT, flush=True)

        # Enforce class names to match the 16-class final.pt model
        CLASSES = [
            'Anjali', 'MATSYA', 'Naagabandha', 'SVASTIKA', 'berunda', 'chakra', 
            'garuda', 'karkota', 'katariswastika', 'katva', 'pasha', 'pushpantha', 
            'sakata', 'shanka', 'shivalinga', 'utsanga'
        ]

        # Process loop
        while True:
            try:
                line = sys.stdin.readline()
                if not line:
                    break
                
                line = line.strip()
                if not line:
                    continue

                # Expecting base64 string (data:image/jpeg;base64,...)
                if ',' in line:
                    line = line.split(',')[1]
                
                # Decode image
                img_bytes = base64.b64decode(line)
                nparr = np.frombuffer(img_bytes, np.uint8)
                img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)

                if img is None:
                    logger.error("Failed to decode image")
                    print(json.dumps({"error": "Image decode failed"}), file=PROTOCOL_OUT, flush=True)
                    continue

                # Run inference
                # conf=0.5 matches our previous high threshold
                results = model.predict(source=img, conf=0.5, verbose=False)
                
                result_data = {
                    "detected": False
                }

                if results and len(results) > 0:
                    r = results[0]
                    if len(r.boxes) > 0:
                        # Find best detection
                        best_conf = 0
                        best_cls = -1
                        
                        for box in r.boxes:
                            conf = float(box.conf[0])
                            cls_id = int(box.cls[0])
                            
                            if conf > best_conf:
                                best_conf = conf
                                best_cls = cls_id
                        
                        if best_cls != -1 and best_cls < len(CLASSES):
                            class_name = CLASSES[best_cls]
                            result_data = {
                                "detected": True,
                                "name": class_name,
                                "confidence": best_conf
                            }
                
                # Send result
                print(json.dumps(result_data), file=PROTOCOL_OUT, flush=True)

            except Exception as e:
                logger.error(f"Error during inference loop: {e}")
                print(json.dumps({"error": str(e)}), file=PROTOCOL_OUT, flush=True)

    except Exception as e:
        logger.error(f"Fatal error: {e}")
        sys.exit(1)

if __name__ == "__main__":
    main()
