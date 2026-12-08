import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera'
import * as Haptics from 'expo-haptics'
import React, { useEffect, useRef } from 'react'
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Theme } from '@/constants/theme'

export function QrScannerModal({
  visible,
  title,
  hint,
  onClose,
  onScanned,
}: {
  readonly visible: boolean
  readonly title: string
  readonly hint: string
  readonly onClose: () => void
  readonly onScanned: (rawValue: string) => void
}) {
  const [permission, requestPermission] = useCameraPermissions()
  const scannedRef = useRef(false)

  useEffect(() => {
    if (visible) {
      scannedRef.current = false
    }
  }, [visible])

  function handleBarcodeScanned(result: BarcodeScanningResult) {
    if (scannedRef.current) return
    const val = result.data?.trim()
    if (!val) return
    scannedRef.current = true
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    onScanned(val)
    onClose()
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
        <View style={styles.topBar}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.subtitle}>{hint}</Text>
          </View>
          <Pressable testID="qr-close-btn" style={styles.closeBtn} onPress={onClose}>
            <Text style={styles.closeText}>Close</Text>
          </Pressable>
        </View>

        {!permission ? (
          <View style={styles.centerCard}>
            <Text style={styles.cardBody}>Checking camera permission...</Text>
          </View>
        ) : !permission.granted ? (
          <View style={styles.centerCard}>
            <Text style={styles.cardTitle}>Camera Permission Needed</Text>
            <Text style={styles.cardBody}>
              Exit0 scans Solana token mints, DEX links, and wallet QR codes entirely on-device. Camera frames are never
              uploaded.
            </Text>
            <Pressable style={styles.limeBtn} onPress={() => void requestPermission()}>
              <Text style={styles.limeBtnText}>ALLOW CAMERA</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.cameraWrap}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={handleBarcodeScanned}
            />
            <View style={styles.overlay} pointerEvents="none">
              <View style={styles.reticle} />
              <Text style={styles.overlayHint}>Align Solana QR code inside frame</Text>
            </View>
          </View>
        )}
      </SafeAreaView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Theme.bg.canvas },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: Theme.border.hairline,
  },
  title: { color: Theme.text.primary, fontSize: 17, fontWeight: '800' },
  subtitle: { color: Theme.text.secondary, fontSize: 12, marginTop: 2 },
  closeBtn: {
    backgroundColor: Theme.bg.elevated,
    borderColor: Theme.border.active,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: Theme.radius.md,
  },
  closeText: { color: Theme.text.primary, fontSize: 13, fontWeight: '700' },
  centerCard: {
    margin: 20,
    backgroundColor: Theme.bg.surface,
    borderColor: Theme.border.hairline,
    borderWidth: 1,
    borderRadius: Theme.radius.xl,
    padding: 20,
    gap: 14,
  },
  cardTitle: { color: Theme.text.primary, fontSize: 17, fontWeight: '800' },
  cardBody: { color: Theme.text.secondary, fontSize: 14, lineHeight: 20 },
  limeBtn: {
    height: 48,
    borderRadius: Theme.radius.md,
    backgroundColor: Theme.accent.lime,
    alignItems: 'center',
    justifyContent: 'center',
  },
  limeBtnText: { color: Theme.text.inverse, fontSize: 13, fontWeight: '900' },
  cameraWrap: { flex: 1, position: 'relative', overflow: 'hidden' },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
  },
  reticle: {
    width: 240,
    height: 240,
    borderRadius: 24,
    borderWidth: 3,
    borderColor: Theme.accent.lime,
    backgroundColor: 'rgba(9, 13, 22, 0.14)',
  },
  overlayHint: {
    color: Theme.text.primary,
    fontSize: 13,
    fontWeight: '700',
    backgroundColor: 'rgba(9, 13, 22, 0.78)',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: Theme.radius.pill,
    overflow: 'hidden',
  },
})
