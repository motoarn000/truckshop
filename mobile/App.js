import React, { useEffect, useState } from "react";
import { SafeAreaView, View, Text, FlatList, TouchableOpacity, TextInput, Alert } from "react-native";
import axios from "axios";

// CHANGE THIS to your PC's IPv4 if testing on phone with Expo Go:
const API_BASE = "http://192.168.1.80:8080"; // <-- replace with your actual PC IP

const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0,10);

export default function App() {
  const [menu, setMenu] = useState(null);
  const [cart, setCart] = useState([]);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [role, setRole] = useState("student");
  const [className, setClassName] = useState("");
  const [slot, setSlot] = useState("break");
  const [orderId, setOrderId] = useState(null);
  const [paymentCode, setPaymentCode] = useState("");

  useEffect(() => {
    axios.get(`${API_BASE}/menus`, { params: { date: tomorrow }})
      .then(r => setMenu(r.data))
      .catch(e => Alert.alert("Error", e.message));
  }, []);

  const addToCart = (item) => {
    setCart(prev => {
      const idx = prev.findIndex(p => p.item_id === item.id);
      if (idx >= 0) { const c = [...prev]; c[idx].qty += 1; return c; }
      return [...prev, { item_id: item.id, name: item.name, qty: 1, extras: [] }];
    });
  };

  const total = cart.reduce((sum, ln) => {
    const mi = menu?.items?.find(i => i.id === ln.item_id);
    return sum + (mi ? mi.price_amount * ln.qty : 0);
  }, 0);

  const placeOrder = async () => {
    try {
      if (!name || !phone) return Alert.alert("Missing", "Enter your name and phone.");
      if (!menu?.id || cart.length === 0) return Alert.alert("Cart empty", "Add at least one item.");
      const payload = {
        user: { name, phone },
        role,
        class_name: role === "student" ? className : null,
        target_date: tomorrow,
        pickup_slot: slot,
        currency: menu.items?.[0]?.currency || "USD",
        items: cart.map(c => ({ item_id: c.item_id, qty: c.qty, extras: [] })),
      };
      const r = await axios.post(`${API_BASE}/orders`, payload);
      setOrderId(r.data.order_id);
      Alert.alert("Order placed", `Total: ${r.data.total_amount} ${r.data.currency}`);
    } catch (e) {
      Alert.alert("Order error", e.response?.data || e.message);
    }
  };

  const submitPayment = async () => {
    try {
      if (!orderId) return Alert.alert("No order", "Place an order first.");
      if (!paymentCode) return Alert.alert("Missing", "Enter the EcoCash code.");
      await axios.post(`${API_BASE}/manual-payments`, {
        order_id: orderId, method: "ecocash", transaction_code: paymentCode
      });
      Alert.alert("Payment", "Code submitted. Staff will confirm.");
    } catch (e) {
      Alert.alert("Payment error", e.response?.data || e.message);
    }
  };

  return (
    <SafeAreaView style={{ flex:1, padding:16, gap:12 }}>
      <Text style={{ fontSize:22, fontWeight:"700" }}>Menu for {tomorrow}</Text>

      {!menu ? <Text>Loading…</Text> :
        <FlatList
          data={menu.items || []}
          keyExtractor={(it) => it.id}
          renderItem={({ item }) => (
            <View style={{ padding:12, borderWidth:1, borderRadius:8, marginBottom:8 }}>
              <Text style={{ fontSize:18, fontWeight:"600" }}>{item.name}</Text>
              <Text>{item.price_amount} {item.currency}</Text>
              <TouchableOpacity onPress={() => addToCart(item)} style={{ marginTop:8, backgroundColor:"#222", padding:8, borderRadius:6 }}>
                <Text style={{ color:"#fff", textAlign:"center" }}>Add</Text>
              </TouchableOpacity>
            </View>
          )}
        />
      }

      <Text style={{ fontSize:18, fontWeight:"700", marginTop:8 }}>Cart (total {total.toFixed(2)})</Text>
      {cart.map(c => (<Text key={c.item_id}>• {c.name} x {c.qty}</Text>))}

      <View style={{ height:1, backgroundColor:"#ddd", marginVertical:8 }} />

      <Text style={{ fontWeight:"700" }}>Your details</Text>
      <TextInput placeholder="Full name" value={name} onChangeText={setName}
        style={{ borderWidth:1, padding:8, borderRadius:6, marginBottom:6 }}/>
      <TextInput placeholder="Phone" value={phone} onChangeText={setPhone} keyboardType="phone-pad"
        style={{ borderWidth:1, padding:8, borderRadius:6, marginBottom:6 }}/>
      <View style={{ flexDirection:"row", gap:8 }}>
        <TouchableOpacity onPress={()=>setRole("student")} style={{ padding:8, borderWidth:1, borderRadius:6, backgroundColor: role==="student"?"#ddd":"#fff" }}>
          <Text>Student</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={()=>setRole("teacher")} style={{ padding:8, borderWidth:1, borderRadius:6, backgroundColor: role==="teacher"?"#ddd":"#fff" }}>
          <Text>Teacher</Text>
        </TouchableOpacity>
      </View>
      {role==="student" && (
        <TextInput placeholder="Class (e.g., Form 3B)" value={className} onChangeText={setClassName}
          style={{ borderWidth:1, padding:8, borderRadius:6, marginTop:6 }}/>
      )}
      <View style={{ flexDirection:"row", gap:8, marginTop:6 }}>
        <TouchableOpacity onPress={()=>setSlot("break")} style={{ padding:8, borderWidth:1, borderRadius:6, backgroundColor: slot==="break"?"#ddd":"#fff" }}>
          <Text>Break</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={()=>setSlot("lunch")} style={{ padding:8, borderWidth:1, borderRadius:6, backgroundColor: slot==="lunch"?"#ddd":"#fff" }}>
          <Text>Lunch</Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity onPress={placeOrder} style={{ marginTop:10, backgroundColor:"#0a7", padding:12, borderRadius:8 }}>
        <Text style={{ color:"#fff", textAlign:"center", fontWeight:"700" }}>Place order</Text>
      </TouchableOpacity>

      {orderId && (
        <View style={{ marginTop:10 }}>
          <Text style={{ fontWeight:"700" }}>Enter EcoCash code for order {orderId.slice(0,8)}…</Text>
          <TextInput placeholder="Transaction code" value={paymentCode} onChangeText={setPaymentCode}
            style={{ borderWidth:1, padding:8, borderRadius:6, marginTop:6 }}/>
          <TouchableOpacity onPress={submitPayment} style={{ marginTop:8, backgroundColor:"#06c", padding:10, borderRadius:8 }}>
            <Text style={{ color:"#fff", textAlign:"center" }}>Submit code</Text>
          </TouchableOpacity>
        </View>
      )}
    </SafeAreaView>
  );
}
